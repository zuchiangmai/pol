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
import { connect, createServer, type Socket } from "node:net";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { formatHumanData } from "@pol/command/format";
import { stringifyJson } from "@pol/command/json-codec";
import { containsControlChar } from "@pol/command/shaping";
import type { CliIo } from "./command.ts";
import type { CommandRuntime } from "./runtime.ts";

interface DaemonCliIo {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
}

interface DaemonExecResult {
  readonly code: number;
  readonly stdout: readonly string[];
  readonly stderr: readonly string[];
}

interface DaemonMeta {
  readonly pid: number;
  readonly socket: string;
  readonly dataDir: string;
  readonly city: string;
  readonly cityInput?: string;
  readonly local: boolean;
  readonly idleMs: number;
  readonly startedAt: number;
}

type DaemonRequest =
  | { readonly op: "ping" }
  | { readonly op: "stop" }
  | { readonly op: "exec"; readonly argv: readonly string[]; readonly stdin?: string }
  | { readonly op: "resume"; readonly argv: readonly string[] };

interface PingResponse {
  readonly ok: true;
  readonly pid: number;
  readonly dataDir: string;
  readonly city: string;
  readonly local: boolean;
  readonly idleMs: number;
  readonly uptimeMs: number;
}

interface StopResponse {
  readonly ok: true;
  readonly stopped: boolean;
}

const DEFAULT_IO: DaemonCliIo = {
  stdout: (line) => process.stdout.write(`${line}\n`),
  stderr: (line) => process.stderr.write(`${line}\n`),
};

const META_FILE = "daemon.json";
const SOCKET_FILE = "daemon.sock";
const MAX_SUN_PATH_BYTES = 96;
const DEFAULT_IDLE_MS = 600_000;
const MIN_IDLE_MS = 500;
const START_TIMEOUT_MS = 10_000;
const STOP_TIMEOUT_MS = 5_000;
const PING_TIMEOUT_MS = 1_500;
const EXEC_TIMEOUT_MS = 120_000;
const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;

const DAEMON_USAGE = `Usage:
  pol daemon start [--dir <path>] [--city <did-or-url>] [--local] [--idle-ms <ms>] [--foreground] [--json]
  pol daemon status [--dir <path>] [--json]
  pol daemon stop [--dir <path>] [--json]

Manage a local warm Unix-socket daemon for low-latency CLI execution.`;

const DAEMON_SUB_USAGE: Readonly<Record<"start" | "status" | "stop", string>> = {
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

function resolveDataDir(rawDir: string | undefined): string {
  const trimmed = rawDir?.trim() ?? "";
  return resolve(trimmed !== "" ? trimmed : defaultPolDataDir());
}

function deriveSocketPath(dataDir: string): string {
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

function ensurePrivateDir(dir: string): void {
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

function writePrivateFile(path: string, content: string): void {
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

function readPrivateFile(path: string): string | undefined {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return undefined;
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error("refusing to read symlink or non-regular file in daemon storage");
  }
  return readFileSync(path, "utf8");
}

function safeUnlink(path: string, kind: "file" | "socket"): void {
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

function inspectSocketSafety(sockPath: string): "ok" | "missing" {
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

function readDaemonMeta(dataDir: string): DaemonMeta | undefined {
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

function sendSocketRequest<T>(sockPath: string, payload: DaemonRequest, timeoutMs: number): Promise<T> {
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
      socket.write(`${stringifyJson(payload)}\n`);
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

interface ActiveDaemonInfo {
  readonly ping: PingResponse;
  readonly socket: string;
  readonly meta?: DaemonMeta;
}

async function probeActiveDaemon(dataDir: string): Promise<ActiveDaemonInfo | undefined> {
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

function cleanupStaleDaemon(dataDir: string): void {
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

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function resolveDaemonEntrypoint(): string {
  const arg1 = process.argv[1];
  if (arg1 && existsSync(arg1)) {
    const file = basename(arg1);
    if (file === "pol.mjs" || file === "main.ts") {
      return resolve(arg1);
    }
  }
  const candidates = [
    resolve(import.meta.dirname, "main.ts"),
    resolve(import.meta.dirname, "pol.mjs"),
    resolve(import.meta.dirname, "..", "pol.mjs"),
    resolve(import.meta.dirname, "..", "dist", "pol.mjs"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return resolve(import.meta.dirname, "main.ts");
}

function emitDaemonError(code: string, messageKey: string, nextStep: string, jsonMode: boolean, io: DaemonCliIo, exitCode: number): number {
  if (jsonMode) {
    io.stdout(
      stringifyJson({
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

function emitDaemonData(data: Record<string, unknown>, jsonMode: boolean, io: DaemonCliIo): number {
  if (jsonMode) {
    io.stdout(stringifyJson({ ok: true, data }));
  } else {
    io.stdout(formatHumanData(data));
  }
  return 0;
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

function matchesDaemonConfig(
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

export async function tryExecViaDaemon(options: {
  readonly dataDir: string;
  readonly argv: readonly string[];
  readonly local: boolean;
  readonly city?: string;
  readonly stdin?: string;
}): Promise<DaemonExecResult | undefined> {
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

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer.unref === "function") timer.unref();
}

async function runDaemonServer(options: {
  readonly dataDir: string;
  readonly city?: string;
  readonly local: boolean;
  readonly idleMs: number;
}): Promise<number> {
  ensurePrivateDir(options.dataDir);
  const existing = await probeActiveDaemon(options.dataDir);
  if (existing) {
    throw new Error("A daemon is already running for this directory.");
  }
  cleanupStaleDaemon(options.dataDir);

  const sockPath = deriveSocketPath(options.dataDir);
  ensurePrivateDir(dirname(sockPath));
  const sockStatus = inspectSocketSafety(sockPath);
  if (sockStatus === "ok") {
    safeUnlink(sockPath, "socket");
  }

  const [{ runCommandCli, runResumeCli }, { startCommandRuntime }] = await Promise.all([import("./command.ts"), import("./runtime.ts")]);
  const runtime: CommandRuntime = await startCommandRuntime({
    profile: "cli",
    dir: options.dataDir,
    ...(options.city !== undefined ? { city: options.city } : {}),
    local: options.local,
    confirmPolicy: "deny",
  });

  const startedAt = Date.now();
  const metaPath = join(options.dataDir, META_FILE);
  const activeSockets = new Set<Socket>();
  let execQueue: Promise<void> = Promise.resolve();
  let activeExecs = 0;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let closing = false;
  let shutdownPromise: Promise<void> | undefined;
  let resolveDone!: () => void;
  const donePromise = new Promise<void>((resolveReady) => {
    resolveDone = resolveReady;
  });

  const clearIdleTimer = (): void => {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  };

  const resetIdleTimer = (): void => {
    clearIdleTimer();
    if (closing || activeExecs > 0) return;
    idleTimer = setTimeout(() => {
      void shutdown();
    }, options.idleMs);
  };

  const server = createServer((socket) => {
    activeSockets.add(socket);
    socket.on("close", () => {
      activeSockets.delete(socket);
    });

    let buffer = "";
    let failed = false;

    const writeReply = (payload: unknown, endAfter = false): void => {
      if (socket.destroyed) return;
      const line = `${stringifyJson(payload)}\n`;
      if (endAfter) {
        socket.end(line);
      } else {
        socket.write(line);
      }
    };

    const handleLine = (line: string): void => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        writeReply({ ok: false, error: "invalid_json" }, true);
        return;
      }
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        writeReply({ ok: false, error: "invalid_request" }, true);
        return;
      }
      const req = parsed as Record<string, unknown>;
      if (req.op === "ping") {
        resetIdleTimer();
        writeReply({
          ok: true,
          pid: process.pid,
          dataDir: options.dataDir,
          city: runtime.cityDid,
          local: runtime.local,
          idleMs: options.idleMs,
          uptimeMs: Date.now() - startedAt,
        });
        return;
      }
      if (req.op === "stop") {
        clearIdleTimer();
        writeReply({ ok: true, stopped: true }, true);
        setImmediate(() => {
          void shutdown();
        });
        return;
      }
      if ((req.op === "exec" || req.op === "resume") && Array.isArray(req.argv) && req.argv.every((item) => typeof item === "string")) {
        const op = req.op;
        const argv = req.argv;
        const stdinText = op === "exec" && typeof req.stdin === "string" ? req.stdin : "";
        activeExecs += 1;
        clearIdleTimer();
        execQueue = execQueue
          .then(async () => {
            const stdoutLines: string[] = [];
            const stderrLines: string[] = [];
            const capturedIo: CliIo = {
              stdout: (outLine) => stdoutLines.push(outLine),
              stderr: (errLine) => stderrLines.push(errLine),
              readStdin: () => stdinText,
              isTTY: false,
            };
            let code = 1;
            try {
              code =
                op === "resume"
                  ? await runResumeCli(argv, capturedIo, { warmRuntime: runtime })
                  : await runCommandCli(argv, capturedIo, { warmRuntime: runtime });
            } catch (err) {
              stderrLines.push(`pol daemon: ${err instanceof Error ? err.message : String(err)}`);
              code = 1;
            }
            writeReply({ code, stdout: stdoutLines, stderr: stderrLines });
          })
          .finally(() => {
            activeExecs -= 1;
            if (activeExecs === 0 && !closing) resetIdleTimer();
          });
        return;
      }
      writeReply({ ok: false, error: "unsupported_operation" }, true);
    };

    socket.on("data", (chunk: Buffer) => {
      if (failed) return;
      buffer += chunk.toString("utf8");
      if (Buffer.byteLength(buffer, "utf8") > MAX_MESSAGE_BYTES) {
        failed = true;
        socket.destroy();
        return;
      }
      let nl = buffer.indexOf("\n");
      while (nl >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line !== "") handleLine(line);
        nl = buffer.indexOf("\n");
      }
    });

    socket.on("error", () => {
      activeSockets.delete(socket);
    });
  });

  const shutdown = (): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;
    closing = true;
    clearIdleTimer();
    shutdownPromise = (async () => {
      const closedServer = new Promise<void>((res) => {
        server.close(() => res());
      });
      await execQueue.catch(() => undefined);
      for (const sock of [...activeSockets]) {
        if (!sock.destroyed) sock.end();
      }
      const forceTimer = setTimeout(() => {
        for (const sock of [...activeSockets]) {
          if (!sock.destroyed) sock.destroy();
        }
      }, 250);
      unrefTimer(forceTimer);
      await closedServer;
      clearTimeout(forceTimer);
      await runtime.dispose({ flush: true }).catch(() => undefined);
      try {
        const currentMeta = readDaemonMeta(options.dataDir);
        if (!currentMeta || currentMeta.pid === process.pid) {
          safeUnlink(metaPath, "file");
        }
      } catch {}
      try {
        safeUnlink(sockPath, "socket");
      } catch {}
      resolveDone();
    })();
    return shutdownPromise;
  };

  try {
    await new Promise<void>((resolveListen, rejectListen) => {
      const onError = (err: unknown): void => {
        server.off("listening", onListening);
        rejectListen(err);
      };
      const onListening = (): void => {
        server.off("error", onError);
        try {
          chmodSync(sockPath, 0o600);
          const meta: DaemonMeta = {
            pid: process.pid,
            socket: sockPath,
            dataDir: options.dataDir,
            city: runtime.cityDid,
            ...(options.city !== undefined ? { cityInput: options.city } : {}),
            local: runtime.local,
            idleMs: options.idleMs,
            startedAt,
          };
          writePrivateFile(metaPath, stringifyJson(meta));
          resolveListen();
        } catch (err) {
          rejectListen(err);
        }
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(sockPath);
    });
  } catch (err) {
    await runtime.dispose({ flush: false }).catch(() => undefined);
    try {
      safeUnlink(sockPath, "socket");
    } catch {}
    throw err;
  }

  const onSignal = (): void => {
    void shutdown();
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  resetIdleTimer();

  try {
    await donePromise;
    return 0;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    clearIdleTimer();
  }
}

async function handleStart(args: readonly string[], io: DaemonCliIo, jsonHint: boolean): Promise<number> {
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

  const dataDir = resolveDataDir(parsed.values.dir);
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
      return await runDaemonServer({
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

  try {
    ensurePrivateDir(dataDir);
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
  cleanupStaleDaemon(dataDir);

  const entryPath = resolveDaemonEntrypoint();
  const childArgs = [
    entryPath,
    "daemon",
    "start",
    "--foreground",
    "--dir",
    dataDir,
    "--idle-ms",
    String(idleMs),
    ...(local ? ["--local"] : []),
    ...(requestedCity !== undefined ? ["--city", requestedCity] : []),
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
      return emitDaemonError("unavailable", spawnError.message, "Verify Node runtime and CLI path.", jsonMode, io, 1);
    }
    const ready = await probeActiveDaemon(dataDir).catch(() => undefined);
    if (ready) {
      return emitDaemonData(
        {
          status: "running",
          pid: ready.ping.pid,
          socket: ready.socket,
          dataDir: ready.ping.dataDir,
          city: ready.ping.city,
          local: ready.ping.local,
          idleMs: ready.ping.idleMs,
        },
        jsonMode,
        io,
      );
    }
    if (exited) {
      return emitDaemonError(
        "unavailable",
        "Daemon process exited before socket became ready.",
        'Retry with "pol daemon start --foreground" to inspect startup failure.',
        jsonMode,
        io,
        1,
      );
    }
    await sleep(25);
  }

  if (child.pid && !exited) {
    try {
      process.kill(child.pid, "SIGTERM");
    } catch {}
  }
  return emitDaemonError(
    "unavailable",
    "Timed out waiting for daemon socket readiness.",
    "Verify directory permissions and retry.",
    jsonMode,
    io,
    1,
  );
}

async function handleStatus(args: readonly string[], io: DaemonCliIo, jsonHint: boolean): Promise<number> {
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

  const dataDir = resolveDataDir(parsed.values.dir);
  try {
    const active = await probeActiveDaemon(dataDir);
    if (active) {
      return emitDaemonData(
        {
          running: true,
          pid: active.ping.pid,
          socket: active.socket,
          dataDir: active.ping.dataDir,
          city: active.ping.city,
          local: active.ping.local,
          idleMs: active.ping.idleMs,
          uptimeMs: active.ping.uptimeMs,
        },
        jsonMode,
        io,
      );
    }
    cleanupStaleDaemon(dataDir);
    return emitDaemonData({ running: false, dataDir }, jsonMode, io);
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

async function handleStop(args: readonly string[], io: DaemonCliIo, jsonHint: boolean): Promise<number> {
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

  const dataDir = resolveDataDir(parsed.values.dir);
  try {
    const meta = readDaemonMeta(dataDir);
    const active = await probeActiveDaemon(dataDir);

    if (!active) {
      if (meta && meta.pid !== process.pid && isProcessAlive(meta.pid)) {
        try {
          process.kill(meta.pid, "SIGTERM");
        } catch {}
        const termDeadline = Date.now() + 2_000;
        while (Date.now() < termDeadline && isProcessAlive(meta.pid)) {
          await sleep(20);
        }
        cleanupStaleDaemon(dataDir);
        return emitDaemonData({ stopped: true, pid: meta.pid, dataDir }, jsonMode, io);
      }
      cleanupStaleDaemon(dataDir);
      return emitDaemonData({ stopped: false, dataDir }, jsonMode, io);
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
      const stillMeta = readDaemonMeta(dataDir) !== undefined;
      const stillAlive = active.ping.pid !== process.pid && isProcessAlive(active.ping.pid);
      if (!stillSocket && !stillMeta && !stillAlive) {
        return emitDaemonData({ stopped: true, pid: active.ping.pid, dataDir }, jsonMode, io);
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
    cleanupStaleDaemon(dataDir);
    return emitDaemonData({ stopped: true, pid: active.ping.pid, dataDir }, jsonMode, io);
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

export async function runDaemonCli(argv: readonly string[], io: DaemonCliIo = DEFAULT_IO): Promise<number> {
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

  if (sub === "start") return handleStart(rest, io, jsonHint);
  if (sub === "status") return handleStatus(rest, io, jsonHint);
  if (sub === "stop") return handleStop(rest, io, jsonHint);

  return emitDaemonError("invalid", `Unknown daemon subcommand "${sub}".`, 'Run "pol daemon --help" for usage.', jsonHint, io, 2);
}
