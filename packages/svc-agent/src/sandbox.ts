import { createHash, randomUUID } from "node:crypto";
import { posix } from "node:path";
import { gzipSync } from "node:zlib";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { type Connection, type SshConnectOptions, sshConnection } from "@earendil-works/pi-env";
import { type Live, readLive } from "@pol/boot/config";
import { asObject } from "@pol/svc-kit";
import { createPiDaemonExecutionEnv, type TeamWorkspaceScope, WORKSPACE_ROOT } from "./pi-env.ts";
import { SandboxCapacityError } from "./sandbox-capacity.ts";
import type { SandboxLeases } from "./sandbox-leases.ts";
import { buildVmTransferCommand, type SandboxTransferEndpoint } from "./workspace-transfer.ts";

export type SandboxLanguage = "sh" | "js" | "py";

export type ExeEgressPolicy = "integrations" | "none" | "all";

export interface SandboxExecRequest {
  readonly code: string;
  readonly language: SandboxLanguage;
  readonly timeoutMs: number;
  readonly maxOutputBytes?: number;
  readonly signal?: AbortSignal;
  readonly env?: Readonly<Record<string, string>>;
  readonly sessionId?: string;
  readonly cwd?: string;
  readonly allowNet?: boolean;
}

export interface SandboxExecResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly timedOut?: boolean;
  readonly sandboxId?: string;
}

export interface SandboxStagedFile {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly clearDirs?: readonly string[];
  readonly ensureDirs?: readonly string[];
  readonly reuseIfUnchanged?: boolean;
}

export interface SandboxOpenEnvOptions {
  readonly sessionId: string;
  readonly cwd?: string;
  readonly teamScope?: TeamWorkspaceScope;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly allowNet?: boolean;
  readonly shellEnv?: Readonly<Record<string, string>>;
}

export interface SandboxBackend {
  readonly name: string;
  readonly supportsClearDirs?: boolean;
  exec(req: SandboxExecRequest): Promise<SandboxExecResult>;
  openExecutionEnv?(opts: SandboxOpenEnvOptions): Promise<ExecutionEnv> | ExecutionEnv;
  vmNameOf?(sessionId: string): string | undefined;
  hasSession?(sessionId: string, allowNet?: boolean): boolean;
  checkSession?(sessionId: string, timeoutMs: number, signal?: AbortSignal, allowNet?: boolean): Promise<boolean>;
  ensureSession?(sessionId: string, timeoutMs: number, signal?: AbortSignal, allowNet?: boolean): Promise<void>;
  releaseSession?(sessionId: string): void;
  reap?(): Promise<void>;
  pauseSession?(sessionId: string): Promise<void>;
  resumeSession?(sessionId: string): Promise<void>;
  stageFiles?(
    sessionId: string,
    files: readonly SandboxStagedFile[],
    timeoutMs: number,
    signal?: AbortSignal,
    allowNet?: boolean,
  ): Promise<void>;
  exportWorkspace?(
    sessionId: string,
    timeoutMs: number,
    signal?: AbortSignal,
    allowNet?: boolean,
    transfer?: SandboxTransferEndpoint & {
      takeArchive?(): Uint8Array | undefined;
    },
  ): Promise<Uint8Array>;
  importWorkspace?(
    sessionId: string,
    archive: Uint8Array,
    timeoutMs: number,
    signal?: AbortSignal,
    allowNet?: boolean,
    transfer?: SandboxTransferEndpoint,
    targetSubdir?: string,
  ): Promise<void>;
  restrictEgress?(sessionId: string): Promise<void>;
  warmStandby?(): Promise<void>;
  closeSession?(sessionId: string): Promise<void>;
  dispose?(): Promise<void>;
}

export interface IronProxyConfig {
  readonly proxyUrl?: string;
  readonly caFile?: string;
  readonly noProxy?: string;
  readonly proxyTokens?: Readonly<Record<string, string>>;
  readonly allowHosts?: readonly string[];
}

export interface ExeDevSandboxOptions {
  readonly baseUrl: string;
  readonly token: Live<string | undefined> | (() => string | undefined);
  readonly image: string;
  readonly baseVm?: Live<string> | (() => string);
  readonly pool?: string | (() => string);
  readonly egress: Live<ExeEgressPolicy | undefined>;
  readonly leases?: SandboxLeases;
  readonly onProviderFailure?: (phase: string, category: string, status: number, exit: number, detail?: string) => void;
  readonly integrations?: Live<readonly string[]> | (() => readonly string[]);
  readonly ironProxy?: Live<IronProxyConfig | undefined> | (() => IronProxyConfig | undefined);
  readonly fetcher?: typeof fetch;
  readonly namePrefix?: string;
  readonly sessionPauseTtlMs?: Live<number> | (() => number);
  readonly sessionIdleTtlMs?: Live<number> | (() => number);
  readonly maxSessions?: Live<number> | (() => number);
  readonly warmStandby?: Live<number> | (() => number);
  readonly sshIdentityFile?: string | (() => string | undefined);
  readonly sshKnownHostsFile?: string;
  readonly sshUser?: string;
  readonly sshDomain?: string;
  readonly createSshConnection?: (opts: SshConnectOptions) => Connection;
  readonly onCleanupError?: (vmName: string, err: unknown) => void;
  readonly onBeforeIdleEvict?: (sessionId: string) => Promise<void> | void;
}

const ENV_KEY = /^[A-Z_][A-Z0-9_]{0,63}$/;
const INTEGRATION_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const SAFE_VM_NAME = /^[a-z0-9][a-z0-9-]{1,62}$/i;
const DEFAULT_MAX_OUTPUT_BYTES = 64_000;
const CLEANUP_TIMEOUT_MS = 10_000;
const LIFECYCLE_TIMEOUT_MS = 30_000;
const DEFAULT_SESSION_PAUSE_TTL_MS = 60_000;
const DEFAULT_SESSION_IDLE_TTL_MS = 600_000;
export const MAX_EXE_POOL_SESSIONS = 1_000;
const DEFAULT_MAX_SESSIONS = MAX_EXE_POOL_SESSIONS;
export const DEFAULT_EXE_POOL = "default";
const HEARTBEAT_MS = 30_000;
const BUNDLE_SINGLE_FILE_MAX_B64 = 48_000;
const EXPORT_WORKSPACE_EXCLUDES = [
  "--exclude='./.pol/plugins.json'",
  "--exclude='./bots/*/.pol/plugins.json'",
  "--exclude='__pycache__'",
  "--exclude='.pytest_cache'",
  "--exclude='.mypy_cache'",
  "--exclude='.ruff_cache'",
  "--exclude='.cache'",
  "--exclude='node_modules'",
  "--exclude='.venv'",
  "--exclude='.next'",
  "--exclude='.turbo'",
  "--exclude='.npm'",
  "--exclude='.pnpm-store'",
].join(" ");
export const EXPORT_WORKSPACE_SH = `test -d /workspace && test -n "$(ls -A /workspace)" && bash -o pipefail -c 'if command -v zstd >/dev/null 2>&1; then tar ${EXPORT_WORKSPACE_EXCLUDES} -cf - -C /workspace . | zstd -q -c | base64; else tar ${EXPORT_WORKSPACE_EXCLUDES} --zstd -cf - -C /workspace . | base64; fi'`;

function isHostMetaPath(relPath: string): boolean {
  const leaf = relPath.startsWith("bots/") ? relPath.slice(relPath.indexOf("/", 5) + 1) : relPath;
  return leaf === ".pol/plugins.json" || leaf === ".pol/SOUL.md" || leaf === ".pol/SESSION.txt";
}

interface ExeReply {
  readonly status: number;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

function stripControlChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    out += code <= 0x1f || code === 0x7f ? " " : input[i];
  }
  return out;
}

function sanitizeProviderDetail(reply: ExeReply): string | undefined {
  const raw = (reply.stderr || reply.stdout)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!raw) return undefined;
  const cleaned = stripControlChars(raw)
    .replace(/\b(?:Bearer\s+|exe[0-9]*_)[A-Za-z0-9._-]+/gi, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return undefined;
  return cleaned.length <= 160 ? cleaned : `${cleaned.slice(0, 157)}...`;
}

function missingVm(reply: ExeReply, name: string): boolean {
  const detail = (reply.stderr || reply.stdout).toLowerCase();
  return (
    (reply.status === 404 || reply.status === 422 || reply.status === 200) &&
    detail.includes(name.toLowerCase()) &&
    /no such vm|unknown vm|vm.*(not found|does not exist|doesn't exist)|no vm (named|with)|cannot find vm|could not find.*vm/.test(detail)
  );
}

function failureCategory(reply: ExeReply, phase?: string): string {
  const detail = reply.stderr || reply.stdout;
  if (reply.status === 401 || reply.status === 403 || /forbidden|permission denied|not allowed/i.test(detail)) return "permission";
  if (reply.status === 402 || /billing|subscription|payment|spending limit/i.test(detail)) return "billing";
  if (
    reply.status === 429 ||
    (reply.status === 503 && /busy|temporarily unavailable|overloaded/i.test(detail)) ||
    /vm[_ -](count )?(limit|quota)|max[_ -]?vms|vm cap|too many (vms|requests)|limit of .* vms|maximum (number of )?vms|insufficient (cpu|memory|capacity|resources)|pool (is )?(full|busy)|capacity (exceeded|unavailable)|out of resources|rate[_ -]limit|exceed.*(vm|machine)|can't create more than/i.test(
      detail,
    )
  )
    return "capacity";
  if (
    reply.status === 422 &&
    phase === "copy" &&
    !/invalid|unknown (flag|option|command|pool)|bad (flag|option|request)|malformed|syntax|unrecognized/i.test(detail)
  )
    return "capacity";
  return "provider";
}
export const STAGE_BASE64_CHUNK_BYTES = 36_000;

export function isSafeSandboxVmName(vmName: string, prefix: string, baseVm?: string): boolean {
  const cleanPrefix = prefix.trim();
  const cleanVm = vmName.trim();
  const cleanBase = baseVm?.trim() ?? "";
  if (!cleanPrefix || !SAFE_VM_NAME.test(cleanVm)) return false;
  if (!cleanVm.startsWith(`${cleanPrefix}-`) || cleanVm.length <= cleanPrefix.length + 1) return false;
  if (cleanBase !== "" && cleanVm === cleanBase) return false;
  return true;
}

export function assertSafeSandboxVmName(vmName: string, prefix: string, baseVm?: string): void {
  if (!isSafeSandboxVmName(vmName, prefix, baseVm)) {
    throw new Error(`refusing to remove non-sandbox VM "${vmName}" (expected prefix "${prefix}-")`);
  }
}

function resolveSandboxFilePath(rawPath: string): {
  readonly relPath: string;
  readonly absPath: string;
  readonly dirPath: string;
} {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes("\u0000")) {
    throw new Error("sandbox file path must be a non-empty string without null bytes");
  }
  const absPath = trimmed.startsWith("/") ? posix.normalize(trimmed) : posix.resolve("/workspace", trimmed);
  if (absPath === "/workspace" || !absPath.startsWith("/workspace/")) {
    throw new Error(`path "${rawPath}" escapes /workspace`);
  }
  const relPath = absPath.slice("/workspace/".length);
  if (!relPath || relPath === ".") {
    throw new Error("a file path inside /workspace is required");
  }
  return { relPath, absPath, dirPath: posix.dirname(absPath) };
}

function splitBase64Chunks(b64: string, maxChunkChars = STAGE_BASE64_CHUNK_BYTES): string[] {
  const aligned = Math.max(4, maxChunkChars - (maxChunkChars % 4));
  if (b64.length === 0) return [];
  const chunks: string[] = [];
  for (let offset = 0; offset < b64.length; offset += aligned) {
    chunks.push(b64.slice(offset, offset + aligned));
  }
  return chunks;
}

export function isBlockedHost(raw: string): boolean {
  const host = raw
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  if (host === "::1" || host === "0:0:0:0:0:0:0:1" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd"))
    return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!ipv4) return false;
  const a = Number(ipv4[1]);
  const b = Number(ipv4[2]);
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

export function parseProxyTokens(raw: string | undefined): Record<string, string> {
  if (!raw || raw.trim() === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("iron-proxy tokens must be a valid JSON object");
  }
  const obj = asObject(parsed);
  if (!obj) {
    throw new Error("iron-proxy tokens must be a JSON object");
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!ENV_KEY.test(k)) throw new Error(`invalid iron-proxy token env key: ${k}`);
    if (typeof v !== "string" || v.length === 0) throw new Error(`iron-proxy token for ${k} must be a non-empty string`);
    out[k] = v;
  }
  return out;
}

export function buildIronProxyEnv(config: IronProxyConfig | undefined): Record<string, string> {
  if (!config) return {};
  const env: Record<string, string> = {};
  if (config.allowHosts) {
    for (const host of config.allowHosts) {
      if (isBlockedHost(host)) throw new Error(`blocked iron-proxy allowlist host: ${host}`);
    }
  }
  if (config.proxyUrl) {
    const parsed = new URL(config.proxyUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`iron-proxy URL must use http or https, got ${parsed.protocol}`);
    }
    env.HTTP_PROXY = config.proxyUrl;
    env.HTTPS_PROXY = config.proxyUrl;
    env.ALL_PROXY = config.proxyUrl;
    env.NO_PROXY = config.noProxy ?? "169.254.169.254,localhost,127.0.0.1";
  }
  if (config.caFile) {
    env.NODE_EXTRA_CA_CERTS = config.caFile;
    env.SSL_CERT_FILE = config.caFile;
  }
  if (config.proxyTokens) {
    for (const [k, v] of Object.entries(config.proxyTokens)) {
      if (!ENV_KEY.test(k)) throw new Error(`invalid iron-proxy token env key: ${k}`);
      env[k] = v;
    }
  }
  return env;
}

const ENSURE_WORKSPACE_SH =
  "if [ ! -d /workspace ]; then (mkdir -p /workspace 2>/dev/null || (sudo -n mkdir -p /workspace && sudo -n chown $(id -u):$(id -g) /workspace)); fi";

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

function buildExeSshCommand(vmName: string, innerScript: string): string {
  return `ssh ${vmName} ${shellQuote(innerScript)}`;
}

function clampOutput(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n[truncated ${text.length - limit} chars]`;
}

function buildRemoteCommand(req: SandboxExecRequest, env: Readonly<Record<string, string>>, runId?: string): string {
  const b64 = Buffer.from(req.code, "utf8").toString("base64");
  const exports = Object.entries(env)
    .filter(([k]) => ENV_KEY.test(k))
    .map(([k, v]) => `export ${k}=${shellQuote(v)}`)
    .join("; ");
  const prefix = exports ? `${exports}; ` : "";
  const cwd = req.cwd ?? "/workspace";
  const cdPart = `${ENSURE_WORKSPACE_SH} && cd ${shellQuote(cwd)} && `;
  const ext = req.language === "js" ? "mjs" : req.language === "py" ? "py" : "sh";
  const bin = req.language === "js" ? "node" : req.language === "py" ? "python3" : "sh";
  if (!runId) {
    const scriptPath = `/tmp/run.${ext}`;
    return `${prefix}${cdPart}printf %s ${shellQuote(b64)} | base64 -d > ${scriptPath} && ${bin} ${scriptPath}`;
  }
  const scriptPath = `./.pol-run-${runId}.${ext}`;
  return `${prefix}${cdPart}printf %s ${shellQuote(b64)} | base64 -d > ${scriptPath} && { ${bin} ${scriptPath}; __rc=$?; rm -f ${scriptPath}; exit $__rc; }`;
}

function parseExitCode(res: Response): number {
  const header = res.headers.get("x-exe-exit");
  if (header !== null) {
    const parsed = Number.parseInt(header.trim(), 10);
    if (Number.isFinite(parsed)) return parsed;
  }
  return res.ok ? 0 : 1;
}

function parseNdjsonBody(
  raw: string,
  fallbackExit: number,
): {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
} {
  const outChunks: Buffer[] = [];
  const errChunks: Buffer[] = [];
  let exitCode = fallbackExit;
  let sawFrame = false;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let frame: unknown;
    try {
      frame = JSON.parse(trimmed);
    } catch {
      continue;
    }
    const obj = asObject(frame);
    if (!obj) continue;
    if (typeof obj.stdout === "string") {
      outChunks.push(Buffer.from(obj.stdout, "base64"));
      sawFrame = true;
    }
    if (typeof obj.stderr === "string") {
      errChunks.push(Buffer.from(obj.stderr, "base64"));
      sawFrame = true;
    }
    if (typeof obj.exit_code === "number" && Number.isFinite(obj.exit_code)) {
      exitCode = obj.exit_code;
      sawFrame = true;
    }
    if (typeof obj.error === "string" && obj.error.length > 0) {
      errChunks.push(Buffer.from(`${obj.error}\n`, "utf8"));
      if (exitCode === 0) exitCode = 1;
      sawFrame = true;
    }
  }
  if (!sawFrame) {
    return { stdout: raw, stderr: "", exitCode: fallbackExit };
  }
  return {
    stdout: Buffer.concat(outChunks).toString("utf8"),
    stderr: Buffer.concat(errChunks).toString("utf8"),
    exitCode,
  };
}

function combineSignals(
  timeoutMs: number,
  outer?: AbortSignal,
): {
  readonly signal: AbortSignal;
  readonly cleanup: () => void;
  readonly didTimeout: () => boolean;
} {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`sandbox timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  timer.unref?.();
  const onOuter = (): void => {
    controller.abort(outer?.reason ?? new Error("aborted"));
  };
  if (outer) {
    if (outer.aborted) onOuter();
    else outer.addEventListener("abort", onOuter, { once: true });
  }
  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      outer?.removeEventListener("abort", onOuter);
    },
  };
}

interface SessionEntry {
  readonly sessionId: string;
  readonly vmName: string;
  egress: ExeEgressPolicy;
  readonly createdAt: number;
  lastToken: string;
  lastUsedAt: number;
  activeCount: number;
  pinned: boolean;
  paused: boolean;
  pausing: Promise<void> | undefined;
  closed: boolean;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
  readonly hostMetaDigests: Map<string, string>;
}

interface StandbyVm {
  readonly vmName: string;
  readonly egress: ExeEgressPolicy;
  readonly createdAt: number;
  readonly token: string;
}

export function exeDevSandbox(opts: ExeDevSandboxOptions): SandboxBackend {
  const fetcher = opts.fetcher ?? fetch;
  const base = opts.baseUrl.replace(/\/+$/, "");
  const prefix = (opts.namePrefix ?? "pol-sbx").replace(/[^a-z0-9-]/gi, "-").toLowerCase();

  const sessions = new Map<string, SessionEntry>();
  const sshDaemonConnections = new Map<string, Connection>();
  const standby: StandbyVm[] = [];
  const warmingTasks = new Set<Promise<void>>();
  const disposeController = new AbortController();
  const booting = new Map<string, Promise<SessionEntry>>();
  const closedDuringBoot = new Set<string>();
  const closingByVm = new Map<string, Promise<void>>();
  const closingBySession = new Map<string, Promise<void>>();
  const copyLocks = new Map<string, Promise<void>>();
  let disposed = false;
  let reserved = 0;
  let tagUnsupportedToken: string | undefined;
  const leases = opts.leases;
  const startFailure = (phase: string, res: ExeReply): Error => {
    const category = failureCategory(res, phase);
    opts.onProviderFailure?.(phase, category, res.status, res.exitCode, sanitizeProviderDetail(res));
    if (category === "capacity") return new SandboxCapacityError();
    if (phase === "importWorkspace") return new Error("Couldn’t restore the saved workspace. Try again.");
    if (phase === "stageFiles" || phase === "exportWorkspace") return new Error("Couldn’t transfer the workspace files. Try again.");
    if (phase === "command") return new Error("The cloud computer stopped after work began. Review the task before continuing.");
    return new Error("Couldn’t start the cloud computer. Try again.");
  };

  const withCopyLock = async <T>(baseVm: string, signal: AbortSignal, work: () => Promise<T>): Promise<T> => {
    signal.throwIfAborted();
    const prev = copyLocks.get(baseVm) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chain = prev.then(
      () => gate,
      () => gate,
    );
    copyLocks.set(baseVm, chain);
    let onAbort: (() => void) | undefined;
    try {
      await Promise.race([
        prev.catch(() => undefined),
        new Promise<never>((_, reject) => {
          if (signal.aborted) {
            reject(signal.reason ?? new Error("aborted"));
            return;
          }
          onAbort = () => reject(signal.reason ?? new Error("aborted"));
          signal.addEventListener("abort", onAbort, { once: true });
        }),
      ]);
      signal.throwIfAborted();
      return await work();
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
      release();
      if (copyLocks.get(baseVm) === chain) {
        copyLocks.delete(baseVm);
      }
    }
  };

  const readToken = (): string | undefined => (typeof opts.token === "function" ? opts.token() : readLive(opts.token));

  const readPool = (): string => {
    const pool = typeof opts.pool === "function" ? opts.pool() : (opts.pool ?? DEFAULT_EXE_POOL);
    if (typeof pool !== "string" || !/^[a-z][a-zA-Z0-9_-]*$/.test(pool)) throw new Error("Invalid exe.dev shared pool name.");
    return pool;
  };

  const readBaseVm = (): string => {
    if (opts.baseVm === undefined) return "";
    const raw = typeof opts.baseVm === "function" ? opts.baseVm() : readLive(opts.baseVm);
    return typeof raw === "string" ? raw.trim() : "";
  };

  const readPauseTtlMs = (): number => {
    const raw =
      opts.sessionPauseTtlMs === undefined
        ? DEFAULT_SESSION_PAUSE_TTL_MS
        : typeof opts.sessionPauseTtlMs === "function"
          ? opts.sessionPauseTtlMs()
          : readLive(opts.sessionPauseTtlMs);
    return Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : DEFAULT_SESSION_PAUSE_TTL_MS;
  };

  const readIdleTtlMs = (): number => {
    const raw =
      opts.sessionIdleTtlMs === undefined
        ? DEFAULT_SESSION_IDLE_TTL_MS
        : typeof opts.sessionIdleTtlMs === "function"
          ? opts.sessionIdleTtlMs()
          : readLive(opts.sessionIdleTtlMs);
    return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : DEFAULT_SESSION_IDLE_TTL_MS;
  };

  const readMaxSessions = (): number => {
    const raw =
      opts.maxSessions === undefined
        ? DEFAULT_MAX_SESSIONS
        : typeof opts.maxSessions === "function"
          ? opts.maxSessions()
          : readLive(opts.maxSessions);
    return Number.isFinite(raw) && raw >= 1 ? Math.min(MAX_EXE_POOL_SESSIONS, Math.trunc(raw)) : DEFAULT_MAX_SESSIONS;
  };

  const readWarmStandby = (): number => {
    const raw =
      opts.warmStandby === undefined ? 0 : typeof opts.warmStandby === "function" ? opts.warmStandby() : readLive(opts.warmStandby);
    return Number.isFinite(raw) && raw > 0 ? Math.min(readMaxSessions(), Math.trunc(raw)) : 0;
  };

  const postExec = async (command: string, token: string, signal: AbortSignal): Promise<ExeReply> => {
    const res = await fetcher(`${base}/exec`, {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/x-ndjson",
        "content-type": "text/plain; charset=utf-8",
      },
      body: command,
      signal,
    });
    const text = await res.text();
    const fallbackExit = parseExitCode(res);
    const contentType = res.headers.get("content-type")?.toLowerCase() ?? "";
    if (contentType.includes("x-ndjson")) {
      const parsed = parseNdjsonBody(text, fallbackExit);
      return { status: res.status, exitCode: parsed.exitCode, stdout: parsed.stdout, stderr: parsed.stderr };
    }
    return { status: res.status, exitCode: fallbackExit, stdout: text, stderr: "" };
  };

  const tagVmBestEffort = async (vmName: string, token: string, signal: AbortSignal): Promise<void> => {
    if (tagUnsupportedToken === token) return;
    try {
      const res = await postExec(`tag ${vmName} pol-sbx`, token, signal);
      if (res.status === 401 || res.status === 403 || res.status === 422) {
        tagUnsupportedToken = token;
      }
    } catch {
      return;
    }
  };

  const removeVm = async (vmName: string, fallbackToken: string): Promise<void> => {
    try {
      assertSafeSandboxVmName(vmName, prefix, readBaseVm());
    } catch (err) {
      opts.onCleanupError?.(vmName, err);
      return;
    }
    const existing = closingByVm.get(vmName);
    if (existing) return existing;
    const task = (async () => {
      const tok = readToken() ?? fallbackToken;
      if (!tok) {
        leases?.retire(vmName);
        opts.onCleanupError?.(vmName, new Error("exe.dev sandbox token is not configured"));
        return;
      }
      const rmSignal = combineSignals(CLEANUP_TIMEOUT_MS);
      try {
        const res = await postExec(`rm ${vmName}`, tok, rmSignal.signal);
        if ((res.status >= 400 || res.exitCode !== 0) && !missingVm(res, vmName)) {
          throw new Error(`exe.dev rm failed (${res.status}/${res.exitCode})`);
        }
        leases?.forget(vmName);
      } catch (err) {
        leases?.retire(vmName);
        opts.onCleanupError?.(
          vmName,
          err instanceof Error && err.message.startsWith("exe.dev rm failed (") ? err : new Error("exe.dev rm failed"),
        );
      } finally {
        rmSignal.cleanup();
      }
    })().finally(() => {
      closingByVm.delete(vmName);
    });
    closingByVm.set(vmName, task);
    return task;
  };

  const inventory = async (token: string, signal: AbortSignal) => {
    const res = await postExec("ls --json", token, signal);
    if (res.status >= 400 || res.exitCode !== 0) throw startFailure("list", res);
    let json: unknown;
    try {
      json = JSON.parse(res.stdout);
    } catch {
      throw new Error("Invalid cloud computer inventory.");
    }
    const rows = asObject(json)?.vms;
    if (!Array.isArray(rows)) throw new Error("Invalid cloud computer inventory.");
    const vms = new Map<string, Record<string, unknown>>();
    for (const raw of rows) {
      const vm = asObject(raw);
      if (!vm || typeof vm.vm_name !== "string") throw new Error("Invalid cloud computer inventory.");
      vms.set(vm.vm_name, vm);
    }
    return vms;
  };

  const ownedVm = (vm: Record<string, unknown>, created: number, pool: string) => {
    const at = typeof vm.created_at === "string" ? Date.parse(vm.created_at) : Number.NaN;
    return (
      vm.type === "pool" &&
      vm.pool_name === pool &&
      Array.isArray(vm.tags) &&
      vm.tags.includes("pol-sbx") &&
      Math.abs(at - created) < 120000
    );
  };

  const sweep = async () => {
    if (!leases || disposed) return;
    const due = leases.expired();
    if (due.length === 0) return;
    const token = readToken();
    if (!token) return;
    const pool = readPool();
    const vms = await inventory(token, AbortSignal.timeout(CLEANUP_TIMEOUT_MS));
    for (const row of due) {
      if (disposed) break;
      if (
        [...sessions.values()].some((entry) => entry.vmName === row.name) ||
        standby.some((item) => item.vmName === row.name) ||
        closingByVm.has(row.name) ||
        !leases.claim(row)
      )
        continue;
      const vm = vms.get(row.name);
      if (
        !vm ||
        !isSafeSandboxVmName(row.name, prefix, readBaseVm()) ||
        !/^[a-f0-9]{12}$/.test(row.name.slice(prefix.length + 1)) ||
        !ownedVm(vm, row.createdAt, pool)
      ) {
        leases.forget(row.name);
        if (vm) opts.onCleanupError?.(row.name, new Error("Cloud computer ownership could not be verified."));
        continue;
      }
      await removeVm(row.name, token);
    }
  };
  let reaping: Promise<void> | undefined;
  const reap = (): Promise<void> => {
    if (!reaping)
      reaping = sweep()
        .catch(() => opts.onCleanupError?.("shared pool", new Error("Cloud computer cleanup check failed.")))
        .finally(() => {
          reaping = undefined;
        });
    return reaping;
  };
  const tick = () => {
    if (disposed) return;
    try {
      leases?.renew();
      void reap();
    } catch {
      opts.onCleanupError?.("shared pool", new Error("Cloud computer lease renewal failed."));
    }
  };
  const heartbeat = leases ? setInterval(tick, HEARTBEAT_MS) : undefined;
  heartbeat?.unref?.();
  if (leases) tick();

  const closeSshDaemonConnection = (vmName: string): Promise<void> => {
    const conn = sshDaemonConnections.get(vmName);
    if (!conn) return Promise.resolve();
    sshDaemonConnections.delete(vmName);
    return conn.close().catch(() => undefined);
  };

  const destroyEntry = (entry: SessionEntry): Promise<void> => {
    if (entry.idleTimer !== undefined) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = undefined;
    }
    entry.closed = true;
    entry.paused = false;
    if (sessions.get(entry.sessionId) === entry) {
      sessions.delete(entry.sessionId);
    }
    const task = Promise.allSettled([closeSshDaemonConnection(entry.vmName), removeVm(entry.vmName, entry.lastToken)])
      .then(() => undefined)
      .finally(() => {
        if (closingBySession.get(entry.sessionId) === task) {
          closingBySession.delete(entry.sessionId);
        }
      });
    closingBySession.set(entry.sessionId, task);
    return task;
  };

  const pauseIdleEntry = (entry: SessionEntry): Promise<void> => {
    if (entry.closed || disposed || entry.activeCount > 0 || entry.pinned || entry.paused) {
      armIdleTimer(entry);
      return Promise.resolve();
    }
    if (entry.pausing) return entry.pausing;
    const tok = readToken() ?? entry.lastToken;
    if (!tok) {
      return destroyEntry(entry);
    }
    const task = (async () => {
      if (opts.onBeforeIdleEvict) {
        await Promise.resolve(opts.onBeforeIdleEvict(entry.sessionId)).catch(() => undefined);
      }
      if (entry.closed || disposed || entry.activeCount > 0 || entry.pinned || entry.paused) {
        armIdleTimer(entry);
        return;
      }
      const idleStartedAt = entry.lastUsedAt;
      const liveTok = readToken() ?? entry.lastToken;
      if (!liveTok) {
        await destroyEntry(entry);
        return;
      }
      const guard = combineSignals(LIFECYCLE_TIMEOUT_MS, disposeController.signal);
      try {
        await closeSshDaemonConnection(entry.vmName);
        const res = await postExec(`pause ${entry.vmName}`, liveTok, guard.signal);
        if (res.status >= 400 || res.exitCode !== 0) {
          await destroyEntry(entry);
          return;
        }
        if (!entry.closed && !disposed) {
          entry.paused = true;
        }
      } catch {
        await destroyEntry(entry);
        return;
      } finally {
        guard.cleanup();
      }
      if (!entry.closed && !disposed && entry.activeCount === 0 && entry.lastUsedAt === idleStartedAt) {
        armIdleTimer(entry);
      }
    })().finally(() => {
      if (entry.pausing === task) entry.pausing = undefined;
    });
    entry.pausing = task;
    return task;
  };

  const evictIdleEntry = async (entry: SessionEntry): Promise<void> => {
    if (entry.closed || disposed || entry.activeCount > 0 || entry.pinned) {
      armIdleTimer(entry);
      return;
    }
    if (opts.onBeforeIdleEvict) {
      await Promise.resolve(opts.onBeforeIdleEvict(entry.sessionId)).catch(() => undefined);
    }
    if (entry.closed || disposed || entry.activeCount > 0 || entry.pinned) {
      armIdleTimer(entry);
      return;
    }
    await destroyEntry(entry);
  };

  const armIdleTimer = (entry: SessionEntry): void => {
    if (entry.idleTimer !== undefined) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = undefined;
    }
    if (entry.closed || disposed || entry.activeCount > 0 || entry.pinned) return;
    const ttlMs = readIdleTtlMs();
    const pauseTtlMs = readPauseTtlMs();
    const elapsed = Math.max(0, Date.now() - entry.lastUsedAt);
    if (!entry.paused && pauseTtlMs > 0 && pauseTtlMs < ttlMs) {
      const pauseDelay = Math.max(1, pauseTtlMs - elapsed);
      const timer = setTimeout(() => {
        entry.idleTimer = undefined;
        void pauseIdleEntry(entry);
      }, pauseDelay);
      timer.unref?.();
      entry.idleTimer = timer;
      return;
    }
    const reapDelay = Math.max(1, ttlMs - elapsed);
    const timer = setTimeout(() => {
      entry.idleTimer = undefined;
      void evictIdleEntry(entry);
    }, reapDelay);
    timer.unref?.();
    entry.idleTimer = timer;
  };

  const readVmConfig = (allowNet?: boolean) => {
    const token = readToken();
    if (!token) throw new Error("exe.dev sandbox token is not configured");
    const configuredEgress = readLive(opts.egress) ?? "integrations";
    if (configuredEgress !== "integrations" && configuredEgress !== "none" && configuredEgress !== "all") {
      throw new Error(`unsupported exe.dev egress policy: ${String(configuredEgress)}`);
    }
    const egress: ExeEgressPolicy = allowNet === false ? "none" : configuredEgress;
    const wireEgress: "integrations" | "all" = egress === "all" ? "all" : "integrations";
    const rawIntegrations =
      opts.integrations === undefined ? [] : typeof opts.integrations === "function" ? opts.integrations() : readLive(opts.integrations);
    const integrations = egress === "none" ? [] : rawIntegrations.map((s) => s.trim()).filter((s) => INTEGRATION_NAME.test(s));
    const proxyCfg =
      opts.ironProxy === undefined ? undefined : typeof opts.ironProxy === "function" ? opts.ironProxy() : readLive(opts.ironProxy);
    const proxyEnv = egress === "none" ? {} : buildIronProxyEnv(proxyCfg);
    return { token, pool: readPool(), egress, wireEgress, integrations, proxyEnv };
  };

  const createVm = async (cfg: ReturnType<typeof readVmConfig>, signal: AbortSignal): Promise<string> => {
    const vmName = `${prefix}-${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const baseVm = readBaseVm();
    assertSafeSandboxVmName(vmName, prefix, baseVm);
    const poolFlag = `--pool=${cfg.pool}`;
    const flags = [
      "new",
      poolFlag,
      "--no-email",
      "--name",
      vmName,
      "--image",
      shellQuote(opts.image),
      `--egress=${cfg.wireEgress}`,
      ...cfg.integrations.map((item) => `--integration=${item}`),
    ];
    leases?.begin(vmName);
    let phase = "copy";
    let reply: ExeReply;
    try {
      if (baseVm && SAFE_VM_NAME.test(baseVm)) {
        reply = await withCopyLock(baseVm, signal, () =>
          postExec(`cp ${baseVm} ${vmName} ${poolFlag} --egress=${cfg.wireEgress}`, cfg.token, signal),
        );
        if ((reply.status >= 400 || reply.exitCode !== 0) && missingVm(reply, baseVm)) {
          phase = "create";
          reply = await postExec(flags.join(" "), cfg.token, signal);
        }
      } else {
        phase = "create";
        reply = await postExec(flags.join(" "), cfg.token, signal);
      }
    } catch (err) {
      leases?.retire(vmName);
      opts.onProviderFailure?.(phase, signal.aborted ? "aborted" : "transport", 0, 1);
      throw err;
    }
    if (reply.status >= 400 || reply.exitCode !== 0) {
      if (reply.status >= 500 || reply.status === 408) leases?.retire(vmName);
      else leases?.forget(vmName);
      throw startFailure(phase, reply);
    }
    await tagVmBestEffort(vmName, cfg.token, signal);
    return vmName;
  };

  const ensureResumed = async (entry: SessionEntry, token: string, signal: AbortSignal): Promise<void> => {
    if (!entry.paused) return;
    const res = await postExec(`resume ${entry.vmName}`, token, signal);
    if (res.status >= 400 || res.exitCode !== 0) {
      throw startFailure("resume", res);
    }
    entry.paused = false;
  };

  const claimStandby = (egress: ExeEgressPolicy): StandbyVm | undefined => {
    const idx = standby.findIndex((item) => item.egress === egress || item.egress === "none");
    if (idx < 0) return undefined;
    return standby.splice(idx, 1)[0];
  };

  const replenishStandby = (): Promise<void> => {
    const target = readWarmStandby();
    if (disposed || target <= 0 || !readToken()) {
      return warmingTasks.size > 0 ? Promise.allSettled([...warmingTasks]).then(() => undefined) : Promise.resolve();
    }
    while (!disposed && standby.length + warmingTasks.size < target && sessions.size + standby.length + reserved < readMaxSessions()) {
      reserved++;
      const task = (async () => {
        const warmSignal = combineSignals(LIFECYCLE_TIMEOUT_MS, disposeController.signal);
        let vmName: string | undefined;
        let tok: string | undefined;
        try {
          const cfg = readVmConfig(undefined);
          tok = cfg.token;
          const createdAt = Date.now();
          vmName = await createVm(cfg, warmSignal.signal);
          const initRes = await postExec(buildExeSshCommand(vmName, ENSURE_WORKSPACE_SH), cfg.token, warmSignal.signal);
          if (initRes.status >= 400 || initRes.exitCode !== 0) {
            throw startFailure("workspace", initRes);
          }
          if (disposed || warmSignal.signal.aborted) {
            await removeVm(vmName, cfg.token);
            return;
          }
          standby.push({ vmName, egress: cfg.egress, createdAt, token: cfg.token });
        } catch {
          if (vmName && !closingByVm.has(vmName)) {
            const fallbackTok = readToken() ?? tok;
            if (fallbackTok) await removeVm(vmName, fallbackTok);
          }
        } finally {
          reserved--;
          warmSignal.cleanup();
        }
      })().finally(() => {
        warmingTasks.delete(task);
      });
      warmingTasks.add(task);
    }
    return warmingTasks.size > 0 ? Promise.allSettled([...warmingTasks]).then(() => undefined) : Promise.resolve();
  };

  if (readWarmStandby() > 0 && readToken()) {
    void replenishStandby();
  }

  const reserve = async (): Promise<void> => {
    while (sessions.size + standby.length + reserved >= readMaxSessions()) {
      const idleStandby = standby.pop();
      if (idleStandby) {
        await removeVm(idleStandby.vmName, idleStandby.token);
        continue;
      }
      if (warmingTasks.size > 0) {
        await Promise.race([...warmingTasks]);
        continue;
      }
      let victim: SessionEntry | undefined;
      for (const entry of sessions.values()) {
        if (entry.activeCount || entry.pinned || entry.closed) continue;
        if (!victim || entry.lastUsedAt < victim.lastUsedAt) victim = entry;
      }
      if (!victim) throw new SandboxCapacityError();
      await destroyEntry(victim);
    }
    if (disposed) throw new Error("exe.dev sandbox backend has been disposed");
    reserved++;
  };

  const beginUse = (entry: SessionEntry) => {
    if (entry.idleTimer !== undefined) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = undefined;
    }
    entry.activeCount++;
  };

  const endUse = (entry: SessionEntry) => {
    entry.activeCount = Math.max(0, entry.activeCount - 1);
    entry.lastUsedAt = Date.now();
    armIdleTimer(entry);
  };

  const acquireSession = async (
    sessionId: string,
    cfg: ReturnType<typeof readVmConfig>,
    timeoutMs: number,
    outerSignal?: AbortSignal,
  ): Promise<SessionEntry> => {
    if (disposed) throw new Error("exe.dev sandbox backend has been disposed");
    const inflightClose = closingBySession.get(sessionId);
    if (inflightClose) await inflightClose;

    const existing = sessions.get(sessionId);
    if (existing && !existing.closed) {
      if (existing.pausing) {
        await existing.pausing.catch(() => undefined);
      }
    }
    const readyExisting = sessions.get(sessionId);
    if (readyExisting && !readyExisting.closed) {
      if (readyExisting.egress !== cfg.egress && readyExisting.egress !== "none") {
        if (readyExisting.activeCount) throw new SandboxCapacityError();
        await destroyEntry(readyExisting);
      } else {
        beginUse(readyExisting);
        try {
          if (readyExisting.paused) {
            const guard = combineSignals(timeoutMs, outerSignal);
            try {
              await ensureResumed(readyExisting, cfg.token, guard.signal);
            } finally {
              guard.cleanup();
            }
          }
          if (readyExisting.closed || disposed || sessions.get(sessionId) !== readyExisting)
            throw new Error("The cloud computer has closed.");
          readyExisting.lastToken = cfg.token;
          return readyExisting;
        } catch (err) {
          endUse(readyExisting);
          throw err;
        }
      }
    }

    const pending = booting.get(sessionId);
    if (pending) {
      const booted = await pending;
      if (booted.closed || disposed) throw new Error("exe.dev sandbox session closed during startup");
      return acquireSession(sessionId, cfg, timeoutMs, outerSignal);
    }

    const tryClaimWarm = (): SessionEntry | undefined => {
      const claimed = claimStandby(cfg.egress);
      if (!claimed) return undefined;
      const entry: SessionEntry = {
        sessionId,
        vmName: claimed.vmName,
        egress: claimed.egress,
        lastToken: cfg.token,
        createdAt: claimed.createdAt,
        lastUsedAt: Date.now(),
        activeCount: 1,
        pinned: false,
        paused: false,
        pausing: undefined,
        closed: false,
        idleTimer: undefined,
        hostMetaDigests: new Map(),
      };
      sessions.set(sessionId, entry);
      void replenishStandby();
      return entry;
    };

    const immediate = tryClaimWarm();
    if (immediate) return immediate;

    closedDuringBoot.delete(sessionId);
    const bootTask = (async (): Promise<SessionEntry> => {
      const bootSignal = combineSignals(timeoutMs, outerSignal);
      let slotReserved = false;
      let vmName: string | undefined;
      try {
        while (warmingTasks.size > 0 && sessions.size + standby.length + reserved >= readMaxSessions()) {
          await Promise.race([
            Promise.race([...warmingTasks]),
            new Promise<never>((_, reject) => {
              if (bootSignal.signal.aborted) {
                reject(bootSignal.signal.reason ?? new Error("aborted"));
                return;
              }
              bootSignal.signal.addEventListener("abort", () => reject(bootSignal.signal.reason ?? new Error("aborted")), {
                once: true,
              });
            }),
          ]);
          const claimedAfterWarm = tryClaimWarm();
          if (claimedAfterWarm) {
            if (disposed || closedDuringBoot.has(sessionId)) {
              closedDuringBoot.delete(sessionId);
              await destroyEntry(claimedAfterWarm);
              throw new Error("exe.dev sandbox session closed during startup");
            }
            return claimedAfterWarm;
          }
        }
        await reserve();
        slotReserved = true;
        const createdAt = Date.now();
        vmName = await createVm(cfg, bootSignal.signal);
        const initRes = await postExec(buildExeSshCommand(vmName, ENSURE_WORKSPACE_SH), cfg.token, bootSignal.signal);
        if (initRes.status >= 400 || initRes.exitCode !== 0) {
          throw startFailure("workspace", initRes);
        }
        const entry: SessionEntry = {
          sessionId,
          vmName,
          egress: cfg.egress,
          lastToken: cfg.token,
          createdAt,
          lastUsedAt: Date.now(),
          activeCount: 1,
          pinned: false,
          paused: false,
          pausing: undefined,
          closed: false,
          idleTimer: undefined,
          hostMetaDigests: new Map(),
        };
        if (disposed || closedDuringBoot.has(sessionId)) {
          closedDuringBoot.delete(sessionId);
          entry.closed = true;
          throw new Error("exe.dev sandbox session closed during startup");
        }
        sessions.set(sessionId, entry);
        return entry;
      } catch (err) {
        if (vmName && !sessions.has(sessionId) && !closingByVm.has(vmName)) {
          await removeVm(vmName, cfg.token);
        }
        if (outerSignal?.aborted || disposed || err instanceof SandboxCapacityError) throw err;
        if (bootSignal.didTimeout()) {
          throw new Error(`sandbox timed out after ${timeoutMs}ms`, { cause: err });
        }
        throw new Error("Couldn’t start the cloud computer. Try again.", { cause: err });
      } finally {
        if (slotReserved) reserved--;
        bootSignal.cleanup();
      }
    })().finally(() => {
      if (booting.get(sessionId) === bootTask) booting.delete(sessionId);
    });

    booting.set(sessionId, bootTask);
    return bootTask;
  };

  const runSshChecked = async (entry: SessionEntry, token: string, inner: string, signal: AbortSignal, label: string): Promise<string> => {
    const res = await postExec(buildExeSshCommand(entry.vmName, inner), token, signal);
    if (res.status >= 400 || res.exitCode !== 0) {
      throw startFailure(label, res);
    }
    return res.stdout;
  };

  const runSshWithGatewayRetry = async (
    entry: SessionEntry,
    token: string,
    inner: string,
    signal: AbortSignal,
    label: string,
  ): Promise<string> => {
    for (let attempt = 0; ; attempt++) {
      const res = await postExec(buildExeSshCommand(entry.vmName, inner), token, signal);
      if (res.status < 400 && res.exitCode === 0) return res.stdout;
      if (attempt === 0 && (res.status === 502 || res.status === 504) && !signal.aborted) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve();
          }, 200);
          const onAbort = () => {
            clearTimeout(timer);
            reject(signal.reason ?? new Error("aborted"));
          };
          signal.addEventListener("abort", onAbort, { once: true });
        });
        continue;
      }
      throw startFailure(label, res);
    }
  };

  function verifyBytes(path: string, bytes: Uint8Array) {
    const expected = createHash("sha256").update(bytes).digest("hex");
    return `digest=$(if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi < ${shellQuote(path)}) && test "\${digest%% *}" = "${expected}"`;
  }

  async function matchingFiles(
    files: readonly {
      readonly absPath: string;
      readonly bytes: Uint8Array;
      readonly reuseIfUnchanged: boolean;
    }[],
    send: (body: string) => Promise<string>,
  ) {
    const matches = new Set<number>();
    let script = "";
    let scriptBytes = 0;
    const flush = async () => {
      if (!script) return;
      for (const index of (await send(script)).split("\n")) {
        if (/^\d+$/.test(index)) matches.add(Number(index));
      }
      script = "";
      scriptBytes = 0;
    };
    for (const [i, file] of files.entries()) {
      if (!file.reuseIfUnchanged) continue;
      const path = shellQuote(file.absPath);
      const guards = [];
      for (let p = file.absPath; p !== "/workspace"; p = posix.dirname(p)) guards.push(`test ! -L ${shellQuote(p)}`);
      const check = `if ${guards.reverse().join(" && ")} && test -f ${path} && ${verifyBytes(file.absPath, file.bytes)}; then echo ${i}; fi\n`;
      const bytes = Buffer.byteLength(shellQuote(check));
      if (bytes > STAGE_BASE64_CHUNK_BYTES) continue;
      if (scriptBytes + bytes > STAGE_BASE64_CHUNK_BYTES) await flush();
      script += check;
      scriptBytes += bytes;
    }
    await flush();
    return matches;
  }

  const transferLimit = 8;
  async function transferBatch<T>(items: readonly T[], limit: number, send: (item: T, index: number) => Promise<unknown>) {
    const pending = items.entries();
    let failed = false;
    const write = async () => {
      try {
        for (const [index, item] of pending) {
          if (failed) return;
          await send(item, index);
        }
      } catch (error) {
        failed = true;
        throw error;
      }
    };
    const sent = await Promise.allSettled(Array.from({ length: Math.min(limit, items.length) }, write));
    const failure = sent.find((res) => res.status === "rejected");
    if (failure) throw failure.reason;
  }

  function writeParts(
    chunks: readonly string[],
    dest: string,
    width: number,
    send: (body: string) => Promise<string>,
    limit = transferLimit,
  ) {
    return transferBatch(chunks, limit, (part, index) =>
      send(`printf %s ${shellQuote(part)} | base64 -d | dd of=${shellQuote(dest)} bs=${width} seek=${index} conv=notrunc 2>/dev/null`),
    );
  }

  const hasSession = (sessionId: string, allowNet?: boolean): boolean => {
    const entry = sessions.get(sessionId.trim());
    const egress = allowNet === false ? "none" : (readLive(opts.egress) ?? "integrations");
    return !!entry && !entry.closed && !disposed && (entry.egress === egress || entry.egress === "none");
  };
  return {
    name: "exe.dev",
    supportsClearDirs: true,
    hasSession,
    reap,
    async checkSession(sessionId, timeoutMs, signal, allowNet) {
      const key = sessionId.trim();
      const entry = sessions.get(key);
      if (!entry || !hasSession(key, allowNet)) return false;
      const cfg = readVmConfig(allowNet);
      const guard = combineSignals(timeoutMs, signal);
      try {
        const vm = (await inventory(cfg.token, guard.signal)).get(entry.vmName);
        if (entry.closed || sessions.get(key) !== entry) return false;
        if (!vm || !ownedVm(vm, entry.createdAt, cfg.pool)) {
          if (entry.idleTimer) clearTimeout(entry.idleTimer);
          entry.closed = true;
          sessions.delete(key);
          leases?.forget(entry.vmName);
          return false;
        }
        if (vm.status === "paused" || vm.status === "stopped") entry.paused = true;
        return true;
      } finally {
        guard.cleanup();
      }
    },
    async ensureSession(sessionId, timeoutMs, signal, allowNet) {
      const key = sessionId.trim();
      if (!key) throw new Error("A cloud computer session is required.");
      const entry = await acquireSession(key, readVmConfig(allowNet), timeoutMs, signal);
      entry.pinned = true;
      endUse(entry);
    },
    releaseSession(sessionId) {
      const entry = sessions.get(sessionId.trim());
      if (!entry) return;
      entry.pinned = false;
      armIdleTimer(entry);
    },
    async exec(req) {
      const cfg = readVmConfig(req.allowNet);
      const mergedEnv: Record<string, string> = { ...cfg.proxyEnv };
      if (req.env) {
        for (const [k, v] of Object.entries(req.env)) {
          if (ENV_KEY.test(k) && !(k in mergedEnv)) mergedEnv[k] = v;
        }
      }
      const maxBytes = req.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
      const sessionId = req.sessionId?.trim();

      if (sessionId) {
        const bootGuard = combineSignals(req.timeoutMs, req.signal);
        let entry: SessionEntry;
        try {
          entry = await acquireSession(sessionId, cfg, req.timeoutMs, req.signal);
        } catch (err) {
          if (bootGuard.didTimeout() || (err instanceof Error && err.message === `sandbox timed out after ${req.timeoutMs}ms`)) {
            return {
              stdout: "",
              stderr: `sandbox timed out after ${req.timeoutMs}ms`,
              exitCode: 124,
              timedOut: true,
            };
          }
          throw err;
        } finally {
          bootGuard.cleanup();
        }

        const runSignal = combineSignals(req.timeoutMs, req.signal);
        try {
          const runId = randomUUID().replace(/-/g, "").slice(0, 8);
          const inner = buildRemoteCommand(req, mergedEnv, runId);
          const execCmd = buildExeSshCommand(entry.vmName, inner);
          const execRes = await postExec(execCmd, cfg.token, runSignal.signal);
          if (execRes.status >= 400) throw startFailure("command", execRes);
          return {
            stdout: clampOutput(execRes.stdout, maxBytes),
            stderr: clampOutput(execRes.stderr, maxBytes),
            exitCode: execRes.exitCode,
            sandboxId: entry.vmName,
          };
        } catch (err) {
          if (runSignal.didTimeout()) {
            return {
              stdout: "",
              stderr: `sandbox timed out after ${req.timeoutMs}ms`,
              exitCode: 124,
              timedOut: true,
              sandboxId: entry.vmName,
            };
          }
          throw err;
        } finally {
          runSignal.cleanup();
          endUse(entry);
        }
      }

      await reserve();
      const runSignal = combineSignals(req.timeoutMs, req.signal);
      let vmName: string | undefined;
      try {
        vmName = await createVm(cfg, runSignal.signal);
        const inner = buildRemoteCommand(req, mergedEnv);
        const execCmd = buildExeSshCommand(vmName, inner);
        const execRes = await postExec(execCmd, cfg.token, runSignal.signal);
        if (execRes.status >= 400) throw startFailure("command", execRes);
        return {
          stdout: clampOutput(execRes.stdout, maxBytes),
          stderr: clampOutput(execRes.stderr, maxBytes),
          exitCode: execRes.exitCode,
          sandboxId: vmName,
        };
      } catch (err) {
        if (runSignal.didTimeout()) {
          return {
            stdout: "",
            stderr: `sandbox timed out after ${req.timeoutMs}ms`,
            exitCode: 124,
            timedOut: true,
            ...(vmName ? { sandboxId: vmName } : {}),
          };
        }
        throw err;
      } finally {
        runSignal.cleanup();
        reserved--;
        if (vmName) {
          await removeVm(vmName, cfg.token);
        }
      }
    },

    async pauseSession(sessionId: string): Promise<void> {
      const key = sessionId.trim();
      if (!key) return;
      const entry = sessions.get(key);
      if (!entry || entry.closed || entry.paused) return;
      const tok = readToken() ?? entry.lastToken;
      if (!tok) throw new Error("exe.dev sandbox token is not configured");
      beginUse(entry);
      const guard = combineSignals(LIFECYCLE_TIMEOUT_MS);
      try {
        const res = await postExec(`pause ${entry.vmName}`, tok, guard.signal);
        if (res.status >= 400 || res.exitCode !== 0) {
          throw new Error(`exe.dev pause failed (${res.status}/${res.exitCode})`);
        }
        entry.paused = true;
      } finally {
        entry.pinned = false;
        endUse(entry);
        guard.cleanup();
      }
    },

    async resumeSession(sessionId: string): Promise<void> {
      const key = sessionId.trim();
      if (!key) return;
      const entry = sessions.get(key);
      if (!entry || entry.closed || !entry.paused) return;
      const tok = readToken() ?? entry.lastToken;
      if (!tok) throw new Error("exe.dev sandbox token is not configured");
      beginUse(entry);
      const guard = combineSignals(LIFECYCLE_TIMEOUT_MS);
      try {
        await ensureResumed(entry, tok, guard.signal);
      } finally {
        endUse(entry);
        guard.cleanup();
      }
    },

    async stageFiles(
      sessionId: string,
      files: readonly SandboxStagedFile[],
      timeoutMs: number,
      signal?: AbortSignal,
      allowNet?: boolean,
    ): Promise<void> {
      const key = sessionId.trim();
      if (!key) throw new Error("stageFiles requires a non-empty sessionId");
      const clearDirsRaw = files.flatMap((file) => file.clearDirs ?? []);
      const clearResolved = [...new Set(clearDirsRaw)].map((dir) => resolveSandboxFilePath(dir));
      const ensureDirsRaw = files.flatMap((file) => file.ensureDirs ?? []);
      const ensureResolved = [...new Set(ensureDirsRaw)].map((dir) => resolveSandboxFilePath(dir));
      if (files.length === 0 && clearResolved.length === 0 && ensureResolved.length === 0) return;
      const preparedFiles = files.map((file) => {
        const path = resolveSandboxFilePath(file.path);
        const cleared = clearResolved.some((dir) => path.absPath === dir.absPath || path.absPath.startsWith(`${dir.absPath}/`));
        return { ...path, bytes: file.bytes, reuseIfUnchanged: file.reuseIfUnchanged === true && !cleared };
      });
      const shouldPack =
        clearResolved.length > 0 ||
        ensureResolved.length > 0 ||
        files.some((file) => file.clearDirs !== undefined || file.ensureDirs !== undefined || file.path.startsWith(".pol/"));
      const effectiveAllowNet = allowNet === false || sessions.get(key)?.egress === "none" ? false : allowNet;
      const cfg = readVmConfig(effectiveAllowNet);
      const entry = await acquireSession(key, cfg, timeoutMs, signal);
      const guard = combineSignals(timeoutMs, signal);
      const send = (body: string) => runSshChecked(entry, cfg.token, body, guard.signal, "stageFiles");
      try {
        for (const dir of clearResolved) {
          for (const cachedPath of [...entry.hostMetaDigests.keys()]) {
            if (cachedPath === dir.absPath || cachedPath.startsWith(`${dir.absPath}/`)) {
              entry.hostMetaDigests.delete(cachedPath);
            }
          }
        }
        const unique = new Set(preparedFiles.map((item) => item.absPath)).size === preparedFiles.length;
        const hostDigests = new Map<number, string>();
        const hostMatches = new Set<number>();
        if (unique) {
          for (const [i, item] of preparedFiles.entries()) {
            if (!isHostMetaPath(item.relPath)) continue;
            const hex = createHash("sha256").update(item.bytes).digest("hex");
            hostDigests.set(i, hex);
            if (item.reuseIfUnchanged && entry.hostMetaDigests.get(item.absPath) === hex) {
              hostMatches.add(i);
            }
          }
        }
        const remoteCheck = unique
          ? await matchingFiles(
              preparedFiles.map((item) => (isHostMetaPath(item.relPath) ? { ...item, reuseIfUnchanged: false } : item)),
              send,
            )
          : new Set<number>();
        const matches = new Set<number>([...hostMatches, ...remoteCheck]);
        const rawPrepared = preparedFiles.filter((_, i) => !matches.has(i));
        if (rawPrepared.length === 0 && clearResolved.length === 0 && ensureResolved.length === 0) return;
        const recordHostMeta = () => {
          for (const [i, item] of preparedFiles.entries()) {
            if (!isHostMetaPath(item.relPath)) continue;
            const hex = hostDigests.get(i) ?? createHash("sha256").update(item.bytes).digest("hex");
            entry.hostMetaDigests.set(item.absPath, hex);
          }
        };
        if (!shouldPack) {
          const limit = unique ? Math.min(4, rawPrepared.length) : 1;
          await transferBatch(rawPrepared, limit, async (item) => {
            const chunks = splitBase64Chunks(Buffer.from(item.bytes).toString("base64"));
            const stage = `${item.dirPath}/.pol-stage-${randomUUID()}`;
            const temp = shellQuote(stage);
            const dest = shellQuote(item.absPath);
            const setup = `${ENSURE_WORKSPACE_SH} && mkdir -p ${shellQuote(item.dirPath)} && umask 077 && set -C`;
            const commit = `${verifyBytes(stage, item.bytes)} && test ! -d ${dest} && mv -f ${temp} ${dest}`;
            try {
              if (chunks.length < 2) {
                await send(`${setup} && printf %s ${shellQuote(chunks[0] ?? "")} | base64 -d > ${temp} && ${commit}`);
              } else {
                await send(`${setup} && : > ${temp}`);
                await writeParts(chunks, stage, (STAGE_BASE64_CHUNK_BYTES * 3) / 4, send, Math.floor(transferLimit / limit));
                await send(commit);
              }
            } catch (error) {
              await send(`rm -f ${temp}`).catch(() => undefined);
              throw error;
            }
          });
          recordHostMeta();
          return;
        }

        const deduped = new Map<
          string,
          {
            readonly relPath: string;
            readonly absPath: string;
            readonly dirPath: string;
            readonly bytes: Uint8Array;
          }
        >();
        for (const item of rawPrepared) {
          deduped.delete(item.absPath);
          deduped.set(item.absPath, item);
        }
        const prepared = [...deduped.values()];
        type SmallEntry = {
          readonly absPath: string;
          readonly dirPath: string;
          readonly bytes: Uint8Array;
          readonly b64: string;
          readonly gzipped: boolean;
        };
        const small: SmallEntry[] = [];
        const large: Array<{
          readonly absPath: string;
          readonly dirPath: string;
          readonly bytes: Uint8Array;
          readonly b64: string;
          readonly gzipped: boolean;
        }> = [];
        for (const item of prepared) {
          const gz = item.bytes.byteLength > 128 ? gzipSync(item.bytes, { level: 9 }) : undefined;
          const useGz = gz !== undefined && gz.byteLength < item.bytes.byteLength;
          const wireBytes = useGz ? gz : item.bytes;
          const b64 = Buffer.from(wireBytes).toString("base64");
          if (b64.length <= BUNDLE_SINGLE_FILE_MAX_B64) {
            small.push({ ...item, b64, gzipped: useGz });
          } else {
            large.push({ ...item, b64, gzipped: useGz });
          }
        }

        const clearAncestors = [
          ...new Set(
            clearResolved.flatMap((d) => {
              const parts = d.relPath.split("/").filter(Boolean);
              const ancestors: string[] = [];
              for (let i = 1; i < parts.length; i++) {
                ancestors.push(`/workspace/${parts.slice(0, i).join("/")}`);
              }
              return ancestors;
            }),
          ),
        ];
        const clearClauses =
          clearResolved.length > 0
            ? [
                ...clearAncestors.map((anc) => `test ! -L ${shellQuote(anc)}`),
                `rm -rf -- ${clearResolved.map((d) => shellQuote(d.absPath)).join(" ")}`,
              ].join(" && ")
            : "";

        const buildBatchScript = (
          batch: readonly SmallEntry[],
          includeClear: boolean,
        ): { readonly script: string; readonly temps: readonly string[] } => {
          const clearPart = includeClear && clearClauses ? ` && ${clearClauses}` : "";
          const extraDirs = includeClear ? ensureResolved.map((d) => d.absPath) : [];
          const dirs = [...new Set([...extraDirs, ...batch.map((item) => item.dirPath)])].map(shellQuote).join(" ");
          const temps: string[] = [];
          const steps: string[] = [];
          for (const item of batch) {
            const stage = `${item.dirPath}/.pol-stage-${randomUUID()}`;
            const temp = shellQuote(stage);
            const dest = shellQuote(item.absPath);
            temps.push(temp);
            const decodeCmd = item.gzipped
              ? `printf %s ${shellQuote(item.b64)} | base64 -d | gzip -dc > ${temp}`
              : `printf %s ${shellQuote(item.b64)} | base64 -d > ${temp}`;
            steps.push(`${decodeCmd} && ${verifyBytes(stage, item.bytes)} && test ! -d ${dest} && mv -f ${temp} ${dest}`);
          }
          const script = `${ENSURE_WORKSPACE_SH}${clearPart} && mkdir -p ${dirs} && umask 077 && set -C && ${steps.join(" && ")}`;
          return { script, temps };
        };

        if (small.length === 0 && (clearClauses || ensureResolved.length > 0)) {
          const extraMkdir = ensureResolved.length > 0 ? ` && mkdir -p ${ensureResolved.map((d) => shellQuote(d.absPath)).join(" ")}` : "";
          await send(`${ENSURE_WORKSPACE_SH}${clearClauses ? ` && ${clearClauses}` : ""}${extraMkdir}`);
        } else if (small.length > 0) {
          const maxBatchBytes = Math.max(STAGE_BASE64_CHUNK_BYTES, BUNDLE_SINGLE_FILE_MAX_B64 + 2_048);
          const batches: SmallEntry[][] = [];
          let current: SmallEntry[] = [];
          for (const item of small) {
            const candidate = [...current, item];
            const includeClear = batches.length === 0;
            const { script } = buildBatchScript(candidate, includeClear);
            if (current.length > 0 && Buffer.byteLength(script, "utf8") > maxBatchBytes) {
              batches.push(current);
              current = [item];
            } else {
              current = candidate;
            }
          }
          if (current.length > 0) batches.push(current);

          const runBatch = async (batch: readonly SmallEntry[], includeClear: boolean): Promise<void> => {
            const { script, temps } = buildBatchScript(batch, includeClear);
            try {
              await send(script);
            } catch (error) {
              await send(`rm -f ${temps.join(" ")}`).catch(() => undefined);
              throw error;
            }
          };

          const [firstBatch, ...restBatches] = batches;
          if (firstBatch) {
            await runBatch(firstBatch, true);
          }
          if (restBatches.length > 0) {
            await transferBatch(restBatches, Math.min(4, restBatches.length), (batch) => runBatch(batch, false));
          }
        }

        if (large.length > 0) {
          const limit = Math.min(4, large.length);
          await transferBatch(large, limit, async (item) => {
            const chunks = splitBase64Chunks(item.b64);
            const stage = `${item.dirPath}/.pol-stage-${randomUUID()}`;
            const gzStage = `${stage}.gz`;
            const temp = shellQuote(stage);
            const tempGz = shellQuote(gzStage);
            const dest = shellQuote(item.absPath);
            const setup = `${ENSURE_WORKSPACE_SH} && mkdir -p ${shellQuote(item.dirPath)} && umask 077 && set -C`;
            const commit = `${verifyBytes(stage, item.bytes)} && test ! -d ${dest} && mv -f ${temp} ${dest}`;
            try {
              if (chunks.length < 2) {
                const decode = item.gzipped
                  ? `printf %s ${shellQuote(chunks[0] ?? "")} | base64 -d | gzip -dc > ${temp}`
                  : `printf %s ${shellQuote(chunks[0] ?? "")} | base64 -d > ${temp}`;
                await send(`${setup} && ${decode} && ${commit}`);
              } else if (item.gzipped) {
                await send(`${setup} && : > ${tempGz}`);
                await writeParts(chunks, gzStage, (STAGE_BASE64_CHUNK_BYTES * 3) / 4, send, Math.floor(transferLimit / limit));
                await send(`gzip -dc ${tempGz} > ${temp} && rm -f ${tempGz} && ${commit}`);
              } else {
                await send(`${setup} && : > ${temp}`);
                await writeParts(chunks, stage, (STAGE_BASE64_CHUNK_BYTES * 3) / 4, send, Math.floor(transferLimit / limit));
                await send(commit);
              }
            } catch (error) {
              await send(item.gzipped ? `rm -f ${temp} ${tempGz}` : `rm -f ${temp}`).catch(() => undefined);
              throw error;
            }
          });
        }
        recordHostMeta();
      } finally {
        guard.cleanup();
        endUse(entry);
      }
    },

    async exportWorkspace(
      sessionId: string,
      timeoutMs: number,
      signal?: AbortSignal,
      allowNet?: boolean,
      transfer?: SandboxTransferEndpoint & {
        takeArchive?(): Uint8Array | undefined;
      },
    ): Promise<Uint8Array> {
      const key = sessionId.trim();
      if (!key) throw new Error("exportWorkspace requires a non-empty sessionId");
      const entry = sessions.get(key);
      if (!entry || entry.closed || disposed) throw new Error("The cloud workspace is no longer available.");
      const restrict = allowNet === false && entry.egress !== "none";
      if (restrict && entry.activeCount) throw new Error("The cloud computer is still running.");
      const cfg = readVmConfig(entry.egress === "none" ? false : allowNet);
      if (entry.pausing) {
        await entry.pausing.catch(() => undefined);
      }
      beginUse(entry);
      const guard = combineSignals(timeoutMs, signal);
      try {
        if (restrict) {
          const changed = await postExec(`egress ${entry.vmName} integrations`, cfg.token, guard.signal);
          if (changed.status >= 400 || changed.exitCode !== 0) throw startFailure("restrict", changed);
        }
        await ensureResumed(entry, cfg.token, guard.signal);
        if (transfer?.mode === "push") {
          await runSshWithGatewayRetry(entry, cfg.token, buildVmTransferCommand(transfer), guard.signal, "exportWorkspace");
          const pushed = transfer.takeArchive?.();
          if (!pushed || pushed.byteLength === 0) {
            throw new Error("Couldn’t read the workspace archive.");
          }
          return pushed;
        }
        const rawOut = await runSshWithGatewayRetry(entry, cfg.token, EXPORT_WORKSPACE_SH, guard.signal, "exportWorkspace");
        const cleaned = rawOut.replace(/\s+/g, "");
        if (!cleaned || cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned))
          throw new Error("Couldn’t read the workspace archive.");
        return new Uint8Array(Buffer.from(cleaned, "base64"));
      } finally {
        guard.cleanup();
        endUse(entry);
        if (restrict) await destroyEntry(entry);
      }
    },

    async importWorkspace(
      sessionId: string,
      archive: Uint8Array,
      timeoutMs: number,
      signal?: AbortSignal,
      allowNet?: boolean,
      transfer?: SandboxTransferEndpoint,
      targetSubdir?: string,
    ): Promise<void> {
      const key = sessionId.trim();
      if (!key) throw new Error("importWorkspace requires a non-empty sessionId");
      if (archive.byteLength === 0) throw new Error("importWorkspace requires a non-empty .tar.zst archive");
      const cleanSubdir = targetSubdir?.trim();
      if (cleanSubdir !== undefined) {
        if (!cleanSubdir || cleanSubdir.includes("..") || !/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(cleanSubdir)) {
          throw new Error(`Invalid importWorkspace targetSubdir: ${targetSubdir}`);
        }
      }
      const effectiveAllowNet = allowNet === false || sessions.get(key)?.egress === "none" ? false : allowNet;
      const cfg = readVmConfig(effectiveAllowNet);
      const entry = await acquireSession(key, cfg, timeoutMs, signal);
      const guard = combineSignals(timeoutMs, signal);
      const send = (body: string) => runSshChecked(entry, cfg.token, body, guard.signal, "importWorkspace");
      if (transfer?.mode === "pull") {
        try {
          const scopedTransfer = cleanSubdir ? { ...transfer, targetSubdir: cleanSubdir } : transfer;
          const preparePullDir = cleanSubdir ? ` && mkdir -p ${WORKSPACE_ROOT}/${cleanSubdir}` : "";
          await send(`${ENSURE_WORKSPACE_SH}${preparePullDir} && ${buildVmTransferCommand(scopedTransfer)}`);
          entry.hostMetaDigests.clear();
          return;
        } finally {
          guard.cleanup();
          endUse(entry);
        }
      }
      const destDir = cleanSubdir ? `${WORKSPACE_ROOT}/${cleanSubdir}` : WORKSPACE_ROOT;
      const prepareDest = cleanSubdir
        ? `rm -rf ${destDir} && mkdir -p ${destDir}`
        : "find /workspace -mindepth 1 -maxdepth 1 -exec rm -rf {} +";
      const width = 45_000;
      const chunks = splitBase64Chunks(Buffer.from(archive).toString("base64"), (width * 4) / 3);
      const archivePath = `/tmp/pol-ckpt.tar.zst.${randomUUID()}`;
      try {
        await send(`umask 077 && set -C && : > ${archivePath}`);
        await writeParts(chunks, archivePath, width, send);
        const verify = verifyBytes(archivePath, archive);
        await runSshChecked(
          entry,
          cfg.token,
          `${verify} && ${ENSURE_WORKSPACE_SH} && bash -o pipefail -c 'if command -v zstd >/dev/null 2>&1; then zstd -q -dc ${archivePath} | tar -tf - >/dev/null; else tar --zstd -tf ${archivePath} >/dev/null; fi' && ${prepareDest} && bash -o pipefail -c 'if command -v zstd >/dev/null 2>&1; then zstd -q -dc ${archivePath} | tar -xf - -C ${destDir}; else tar --zstd -xf ${archivePath} -C ${destDir}; fi' && rm -f ${archivePath}`,
          guard.signal,
          "importWorkspace",
        );
        entry.hostMetaDigests.clear();
      } catch (err) {
        await postExec(buildExeSshCommand(entry.vmName, `rm -f ${archivePath}`), cfg.token, guard.signal).catch(() => undefined);
        throw err;
      } finally {
        guard.cleanup();
        endUse(entry);
      }
    },

    async restrictEgress(sessionId: string): Promise<void> {
      const key = sessionId.trim();
      if (!key || disposed) return;
      const entry = sessions.get(key);
      if (!entry || entry.closed || entry.egress === "none") return;
      const tok = readToken() ?? entry.lastToken;
      if (!tok) throw new Error("exe.dev sandbox token is not configured");
      const guard = combineSignals(LIFECYCLE_TIMEOUT_MS);
      try {
        const res = await postExec(`egress ${entry.vmName} integrations`, tok, guard.signal);
        if (res.status >= 400 || res.exitCode !== 0) {
          throw startFailure("restrict", res);
        }
        entry.egress = "none";
      } finally {
        guard.cleanup();
      }
    },

    warmStandby(): Promise<void> {
      return replenishStandby();
    },

    vmNameOf(sessionId: string): string | undefined {
      const entry = sessions.get(sessionId.trim());
      return entry && !entry.closed ? entry.vmName : undefined;
    },

    ...(opts.sshIdentityFile && opts.sshKnownHostsFile
      ? {
          async openExecutionEnv(envOpts: SandboxOpenEnvOptions): Promise<ExecutionEnv> {
            const identityFile = typeof opts.sshIdentityFile === "function" ? opts.sshIdentityFile() : opts.sshIdentityFile;
            const knownHostsFile = opts.sshKnownHostsFile;
            if (!identityFile || !knownHostsFile) {
              throw new Error("SSH identity and known_hosts files are required for pi-env SSH transport");
            }
            const cfg = readVmConfig(envOpts.allowNet);
            const entry = await acquireSession(envOpts.sessionId, cfg, envOpts.timeoutMs ?? LIFECYCLE_TIMEOUT_MS, envOpts.signal);
            endUse(entry);
            let connection = sshDaemonConnections.get(entry.vmName);
            if (!connection) {
              const domain = opts.sshDomain ?? "exe.xyz";
              const connectOpts: SshConnectOptions = {
                host: `${entry.vmName}.${domain}`,
                user: opts.sshUser ?? "exedev",
                identityFile,
                knownHostsFile,
                hostKeyAlias: `pol-sbx-${entry.vmName}`,
                binary: "/usr/local/bin/pi-env",
              };
              connection = opts.createSshConnection ? opts.createSshConnection(connectOpts) : sshConnection(connectOpts).connection;
              sshDaemonConnections.set(entry.vmName, connection);
            }
            const mergedShellEnv: Record<string, string> = { ...envOpts.shellEnv, ...cfg.proxyEnv };
            const hasShellEnv = Object.keys(mergedShellEnv).length > 0;
            return createPiDaemonExecutionEnv({
              connection,
              sessionId: envOpts.sessionId,
              realWorkspaceRoot: WORKSPACE_ROOT,
              local: false,
              ...(envOpts.cwd ? { cwd: envOpts.cwd } : {}),
              ...(envOpts.teamScope ? { teamScope: envOpts.teamScope } : {}),
              ...(envOpts.timeoutMs !== undefined ? { defaultTimeoutMs: envOpts.timeoutMs } : {}),
              ...(hasShellEnv ? { shellEnv: mergedShellEnv } : {}),
              closeConnectionOnCleanup: false,
            });
          },
        }
      : {}),

    async closeSession(sessionId: string): Promise<void> {
      const key = sessionId.trim();
      if (!key) return;
      if (booting.has(key)) {
        closedDuringBoot.add(key);
      }
      const existing = sessions.get(key);
      if (existing) {
        await destroyEntry(existing);
      }
      const pendingBoot = booting.get(key);
      if (pendingBoot) {
        await pendingBoot.catch(() => undefined);
      }
      const pendingClose = closingBySession.get(key);
      if (pendingClose) {
        await pendingClose;
      }
    },

    async dispose(): Promise<void> {
      disposed = true;
      disposeController.abort(new Error("exe.dev sandbox backend has been disposed"));
      clearInterval(heartbeat);
      for (const key of booting.keys()) {
        closedDuringBoot.add(key);
      }
      const entries = [...sessions.values()];
      const idleStandby = standby.splice(0, standby.length);
      const openSshVmNames = [...sshDaemonConnections.keys()];
      await Promise.allSettled([
        reaping,
        ...entries.map((entry) => destroyEntry(entry)),
        ...openSshVmNames.map((vmName) => closeSshDaemonConnection(vmName)),
        ...idleStandby.map((item) => removeVm(item.vmName, item.token)),
        ...[...warmingTasks],
        ...[...booting.values()].map((p) => p.catch(() => undefined)),
        ...closingByVm.values(),
      ]);
      const leftoverSsh = [...sshDaemonConnections.keys()];
      if (leftoverSsh.length > 0) {
        await Promise.allSettled(leftoverSsh.map((vmName) => closeSshDaemonConnection(vmName)));
      }
      const leftover = standby.splice(0, standby.length);
      if (leftover.length > 0) {
        await Promise.allSettled(leftover.map((item) => removeVm(item.vmName, item.token)));
      }
    },
  };
}
