import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { closeSync, createReadStream, openSync, readFileSync, readSync, statSync } from "node:fs";
import { posix } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { awaitWithContext, BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import {
  Connection,
  isConnectionLost,
  RemoteExecutionEnv,
  type SshConnectOptions,
  sshArguments,
  sshConnection,
} from "@earendil-works/pi-env";
import { ExeAPIError, ExeProtocolError, exedev, signToken } from "@exedev/sdk";
import { type Live, readLive, type VolatileSnapshot } from "@pol/boot/config";
import { asObject } from "@pol/svc-kit";
import PQueue from "p-queue";
import { shellQuote } from "rakazo-computer";
import { createPiDaemonExecutionEnv, type TeamWorkspaceScope, WORKSPACE_ROOT } from "./pi-env.ts";
import { SandboxCapacityError } from "./sandbox-capacity.ts";
import type { SandboxLeases } from "./sandbox-leases.ts";
import {
  buildVmExportWorkspaceCommand,
  buildVmTransferCommand,
  extractArchiveCidManifest,
  MAX_WORKSPACE_TRANSFER_BYTES,
  normalizeWorkspaceRelPath,
  type SandboxTransferEndpoint,
  sanitizeTransferSubdir,
  sha256HexOf,
  transferTimeout,
  verifyExportedArchiveCids,
  type WorkspaceCidFileEntry,
  type WorkspaceTransfer,
} from "./workspace-transfer.ts";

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
  readonly detached?: boolean;
}

export interface SandboxExecResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly timedOut?: boolean;
  readonly sandboxId?: string;
}

export type FilePullSource = Uint8Array | { readonly filePath: string; readonly size: number; readonly sha256?: string };

type FilePull = (source: FilePullSource) => { readonly url: string; readonly token: string; release(): void };

export interface SandboxStagedFile {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly filePath?: string;
  readonly size?: number;
  readonly sha256?: string;
  readonly clearDirs?: readonly string[];
  readonly ensureDirs?: readonly string[];
  readonly reuseIfUnchanged?: boolean;
}

const STREAM_PULL_MIN_BYTES = 8 * 1024 * 1024;
const SHA256_BUF_BYTES = 256 * 1024;

function sha256FilePathSync(filePath: string): string {
  const hash = createHash("sha256");
  const fd = openSync(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(SHA256_BUF_BYTES);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      hash.update(n === buf.length ? buf : buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

function readStagedBytes(file: Pick<SandboxStagedFile, "bytes" | "filePath">): Uint8Array {
  if (file.bytes.byteLength > 0 || !file.filePath) return file.bytes;
  const buf = readFileSync(file.filePath);
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

export interface SandboxOpenEnvOptions {
  readonly sessionId: string;
  readonly cwd?: string;
  readonly teamScope?: TeamWorkspaceScope;
  readonly timeoutMs?: number;
  readonly defaultTimeoutMs?: number | (() => number);
  readonly signal?: AbortSignal;
  readonly allowNet?: boolean;
  readonly shellEnv?: Readonly<Record<string, string>>;
  readonly onActivity?: () => void;
}

export interface SandboxDirectCidTransfer {
  readonly verifyBlob?: (entry: WorkspaceCidFileEntry) => boolean;
  readonly readBlob: (entry: WorkspaceCidFileEntry) => Uint8Array | undefined;
  readonly materializeForDisk: (signal?: AbortSignal) => Promise<Uint8Array>;
}

export interface SandboxBackend {
  readonly name: string;
  readonly supportsClearDirs?: boolean;
  exec(req: SandboxExecRequest): Promise<SandboxExecResult>;
  openOfflineEnv?(opts: SandboxOpenEnvOptions, directory: string): Promise<ExecutionEnv>;
  openExecutionEnv?(opts: SandboxOpenEnvOptions): Promise<ExecutionEnv> | ExecutionEnv;
  vmNameOf?(sessionId: string): string | undefined;
  hasSession?(sessionId: string, allowNet?: boolean): boolean;
  canReachHost?(sessionId: string, allowNet?: boolean): boolean;
  supportsDirectCidTransfer?(): boolean;
  checkSession?(sessionId: string, timeoutMs: number, signal?: AbortSignal, allowNet?: boolean): Promise<boolean>;
  ensureSession?(sessionId: string, timeoutMs: number, signal?: AbortSignal, allowNet?: boolean): Promise<void>;
  releaseSession?(sessionId: string): void;
  reap?(): Promise<void>;
  pauseSession?(sessionId: string): Promise<void>;
  isSessionPaused?(sessionId: string): boolean;
  stageFiles?(
    sessionId: string,
    files: readonly SandboxStagedFile[],
    timeoutMs: number,
    signal?: AbortSignal,
    allowNet?: boolean,
    openPull?: FilePull,
  ): Promise<void>;
  exportWorkspace?(
    sessionId: string,
    timeoutMs: number,
    signal?: AbortSignal,
    allowNet?: boolean,
    transfer?: SandboxTransferEndpoint & {
      takeArchive?(): Uint8Array | undefined;
    },
    knownCids?: readonly WorkspaceCidFileEntry[],
  ): Promise<Uint8Array>;
  importWorkspace?(
    sessionId: string,
    archive: Uint8Array,
    timeoutMs: number,
    signal?: AbortSignal,
    allowNet?: boolean,
    transfer?: SandboxTransferEndpoint,
    targetSubdir?: string,
    merge?: boolean,
    transferTimeoutMs?: number,
    cidTransfer?: SandboxDirectCidTransfer,
  ): Promise<void>;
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
  readonly sshKnownHostsFile?: string | (() => string | undefined);
  readonly sshHostKeyAlias?: string;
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
const API_TOKEN_TTL_SEC = 3_600;
const API_TOKEN_RENEW_MARGIN_SEC = 300;
const API_TOKEN_CMDS = ["cp", "new", "ls", "rm", "pause", "resume", "ssh", "tag", "egress"] as const;
const VM_TOKEN_TTL_SEC = 7_200;
const VM_TOKEN_RENEW_MARGIN_SEC = 300;
const BRIDGE_MIN_BYTES = 64 * 1024;
const BRIDGE_IDLE_MS = 30_000;
const BRIDGE_CONNECT_MS = 15_000;
const BRIDGE_MIN_BYTES_PER_SEC = 1_048_576;
const PART_GLOB = "[0-9][0-9][0-9][0-9][0-9][0-9]";
const DETACHED_POLL_INTERVAL_MS = 2_000;
const HOST_BUSY_MAX_RETRIES = 2;
const OPENSSH_KEY_RE = /-----BEGIN OPENSSH PRIVATE KEY-----([\s\S]*?)-----END OPENSSH PRIVATE KEY-----/;

export type ExeCredential =
  | { readonly kind: "api_token"; readonly token: string; readonly raw: string }
  | { readonly kind: "ssh_private_key"; readonly privateKey: string; readonly raw: string };

export function normalizeOpenSshPrivateKey(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const unescaped = !trimmed.includes("\n") && trimmed.includes("\\n") ? trimmed.replaceAll("\\n", "\n") : trimmed.replaceAll("\r\n", "\n");
  const match = OPENSSH_KEY_RE.exec(unescaped);
  const body = match?.[1]?.replace(/\s+/g, "") ?? "";
  if (!body) return undefined;
  const lines = body.match(/.{1,70}/g)?.join("\n") ?? "";
  return `-----BEGIN OPENSSH PRIVATE KEY-----\n${lines}\n-----END OPENSSH PRIVATE KEY-----\n`;
}

export function isOpenSshPrivateKey(raw: string | undefined): boolean {
  return normalizeOpenSshPrivateKey(raw) !== undefined;
}

export function parseExeCredential(raw: string | undefined): ExeCredential | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const privateKey = normalizeOpenSshPrivateKey(trimmed);
  if (privateKey) return { kind: "ssh_private_key", privateKey, raw: privateKey };
  return { kind: "api_token", token: trimmed, raw: trimmed };
}
export const EXPORT_WORKSPACE_SH = buildVmExportWorkspaceCommand();

function isHostMetaPath(relPath: string): boolean {
  const leaf = relPath.startsWith("bots/") ? relPath.slice(relPath.indexOf("/", 5) + 1) : relPath;
  return leaf === ".pol/plugins.json" || leaf === ".pol/SOUL.md" || leaf === ".pol/SESSION.txt";
}

interface ExeReply {
  readonly stdoutBytes?: Uint8Array;
  readonly data?: unknown;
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
    ((reply.status === 422 || reply.status === 503) && /host is busy|try again in \d+s/i.test(detail)) ||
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

function parseHostBusyDelayMs(reply: ExeReply): number {
  const match = /try again in (\d+)s/i.exec(reply.stderr || reply.stdout);
  const seconds = match?.[1] ? Number.parseInt(match[1], 10) : 2;
  return Math.min(10_000, Math.max(250, seconds * 1_000));
}

function isHostBusyReply(reply: ExeReply): boolean {
  return reply.status === 422 && /host is busy/i.test(reply.stderr || reply.stdout);
}

export const STAGE_BASE64_CHUNK_BYTES = 60_000;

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

function combineSignals(timeoutMs: number, outer?: AbortSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`sandbox timed out after ${timeoutMs}ms`)), timeoutMs);
  timer.unref();
  return {
    signal: outer ? AbortSignal.any([outer, controller.signal]) : controller.signal,
    didTimeout: () => controller.signal.aborted,
    cleanup: () => clearTimeout(timer),
  };
}

function bridgeDeadline(outer: AbortSignal, ms: number) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (next: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(new Error("The transfer bridge stopped responding.")), next);
    timer.unref?.();
  };
  arm(ms);
  return { signal: AbortSignal.any([outer, controller.signal]), arm, cleanup: () => clearTimeout(timer) };
}

function bridgeBudgetMs(bytes: number): number {
  return BRIDGE_CONNECT_MS + Math.ceil(bytes / BRIDGE_MIN_BYTES_PER_SEC) * 1_000;
}

interface CachedVmToken {
  readonly value: string;
  readonly expiresAtSec: number;
  readonly label: string;
}

interface SessionEntry {
  readonly sessionId: string;
  readonly vmName: string;
  readonly egress: ExeEgressPolicy;
  readonly createdAt: number;
  lastToken: string;
  vmToken?: CachedVmToken | undefined;
  lastUsedAt: number;
  activeCount: number;
  pins: number;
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

interface CachedApiToken {
  readonly value: string;
  readonly expiresAtSec: number;
}

function buildBridgeScript(
  mode: "PUT" | "GET",
  targetPath: string,
  secret: string,
  expectedBytes: number,
  expectedSha256: string,
  ports: readonly number[],
  portFile: string,
  scriptFile: string,
  pidFile: string,
): string {
  return [
    'import http from "node:http";',
    'import fs from "node:fs";',
    'import crypto from "node:crypto";',
    `const MODE=${JSON.stringify(mode)};`,
    `const TARGET=${JSON.stringify(targetPath)};`,
    `const SECRET=Buffer.from(${JSON.stringify(secret)},"utf8");`,
    `const EXPECT_LEN=${expectedBytes};`,
    `const EXPECT_SHA=${JSON.stringify(expectedSha256)};`,
    `const PORTS=${JSON.stringify(ports)};`,
    `const PORT_FILE=${JSON.stringify(portFile)};`,
    `const SCRIPT_FILE=${JSON.stringify(scriptFile)};`,
    `const PID_FILE=${JSON.stringify(pidFile)};`,
    "try{fs.rmSync(SCRIPT_FILE,{force:true});}catch{}",
    "try{fs.writeFileSync(PID_FILE,String(process.pid)+'\\n',{mode:0o600});}catch{}",
    "let done=false;",
    "const finish=()=>{if(done)return;done=true;clearTimeout(idle);try{fs.rmSync(PID_FILE,{force:true});}catch{}try{fs.rmSync(PORT_FILE,{force:true});}catch{}server.close(()=>process.exit(0));};",
    `const idle=setTimeout(()=>{if(!done)fs.rmSync(TARGET,{force:true});finish();},${BRIDGE_IDLE_MS});`,
    "idle.unref?.();",
    "const eq=(v)=>{if(typeof v!=='string')return false;const b=Buffer.from(v,'utf8');return b.length===SECRET.length&&crypto.timingSafeEqual(b,SECRET);};",
    "const server=http.createServer((req,res)=>{",
    "if(done||req.method!==MODE||req.url!=='/xfer'||!eq(req.headers['x-pol-bridge-token'])){res.writeHead(403,{'connection':'close'}).end();return;}",
    "if(MODE==='PUT'){",
    "let fd=-1;try{fd=fs.openSync(TARGET,fs.constants.O_WRONLY|(fs.constants.O_NOFOLLOW??0)|(fs.constants.O_NONBLOCK??0));if(!fs.fstatSync(fd).isFile()){fs.closeSync(fd);fd=-1;throw new Error('not file');}fs.ftruncateSync(fd,0);}catch{if(fd>=0)try{fs.closeSync(fd);}catch{}res.writeHead(422,{'connection':'close'}).end('',finish);return;}",
    "const h=crypto.createHash('sha256');let n=0;let bad=false;",
    "const out=fs.createWriteStream('',{fd,autoClose:true});",
    "const fail=()=>{if(bad)return;bad=true;out.destroy();fs.rmSync(TARGET,{force:true});if(!res.headersSent)res.writeHead(422,{'connection':'close'}).end('',finish);else finish();};",
    "req.on('data',(c)=>{if(bad)return;n+=c.length;if(n>EXPECT_LEN){fail();req.destroy();return;}h.update(c);if(!out.write(c))req.pause();});",
    "out.on('drain',()=>req.resume());",
    "out.on('error',()=>fail());",
    "req.on('error',()=>fail());",
    "req.on('end',()=>{if(bad)return;out.end(()=>{if(bad||n!==EXPECT_LEN||h.digest('hex')!==EXPECT_SHA){fail();}else{res.writeHead(200,{'content-type':'application/json','connection':'close'}).end('{\"ok\":true}',finish);}});});",
    "return;}",
    "let fd=-1;let st;try{fd=fs.openSync(TARGET,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0)|(fs.constants.O_NONBLOCK??0));st=fs.fstatSync(fd);if(!st.isFile()){fs.closeSync(fd);fd=-1;throw new Error('not file');}}catch{if(fd>=0)try{fs.closeSync(fd);}catch{}res.writeHead(404,{'connection':'close'}).end('',finish);return;}",
    "res.writeHead(200,{'content-type':'application/octet-stream','content-length':String(st.size),'connection':'close'});",
    "const inp=fs.createReadStream('',{fd,autoClose:true});",
    "inp.on('error',()=>{res.destroy();fs.rmSync(TARGET,{force:true});finish();});",
    "res.on('finish',()=>{fs.rmSync(TARGET,{force:true});finish();});",
    "inp.pipe(res);",
    "});",
    "let idx=0;",
    "const listen=()=>{if(idx>=PORTS.length){finish();return;}const p=PORTS[idx++];server.once('error',(e)=>{if(e?.code==='EADDRINUSE')listen();else finish();});server.listen(p,'0.0.0.0',()=>{fs.writeFileSync(PORT_FILE,String(p)+'\\n',{mode:0o600});});};",
    "listen();",
  ].join("");
}

function credKeyOf(raw: string): string {
  return sha256HexOf(Buffer.from(raw, "utf8"));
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
  const booting = new Map<string, { controller: AbortController; ready: Promise<SessionEntry>; waiters: number; closing?: boolean }>();
  const closingByVm = new Map<string, Promise<void>>();
  const closingBySession = new Map<string, Promise<void>>();
  const copies = new PQueue({ concurrency: 1 });
  let disposed = false;
  let reserved = 0;
  const tagUnsupportedCredKeys = new Set<string>();
  const vmTokenUnsupportedCredKeys = new Set<string>();
  const apiTokenCache = new Map<string, CachedApiToken>();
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

  const readOpt = <T>(val: Live<T> | (() => T) | undefined): T | VolatileSnapshot<T> | undefined =>
    val === undefined ? undefined : typeof val === "function" ? (val as () => T)() : readLive(val);

  const readToken = (): string | undefined => readOpt(opts.token);

  const readPool = (): string => {
    const pool = typeof opts.pool === "function" ? opts.pool() : (opts.pool ?? DEFAULT_EXE_POOL);
    if (typeof pool !== "string" || !/^[a-z][a-zA-Z0-9_-]*$/.test(pool)) throw new Error("Invalid exe.dev shared pool name.");
    return pool;
  };

  const readBaseVm = (): string => {
    const raw = readOpt(opts.baseVm);
    return typeof raw === "string" ? raw.trim() : "";
  };

  const readPauseTtlMs = (): number => {
    const raw = readOpt(opts.sessionPauseTtlMs) ?? DEFAULT_SESSION_PAUSE_TTL_MS;
    return Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : DEFAULT_SESSION_PAUSE_TTL_MS;
  };

  const readIdleTtlMs = (): number => {
    const raw = readOpt(opts.sessionIdleTtlMs) ?? DEFAULT_SESSION_IDLE_TTL_MS;
    return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : DEFAULT_SESSION_IDLE_TTL_MS;
  };

  const readMaxSessions = (): number => {
    const raw = readOpt(opts.maxSessions) ?? DEFAULT_MAX_SESSIONS;
    return Number.isFinite(raw) && raw >= 1 ? Math.min(MAX_EXE_POOL_SESSIONS, Math.trunc(raw)) : DEFAULT_MAX_SESSIONS;
  };

  const readWarmStandby = (): number => {
    const raw = readOpt(opts.warmStandby) ?? 0;
    return Number.isFinite(raw) && raw > 0 ? Math.min(readMaxSessions(), Math.trunc(raw)) : 0;
  };

  const resolveApiToken = async (raw: string): Promise<string> => {
    const cred = parseExeCredential(raw);
    if (!cred) throw new Error("exe.dev sandbox token is not configured");
    if (cred.kind === "api_token") return cred.token;
    const key = credKeyOf(cred.raw);
    const nowSec = Math.floor(Date.now() / 1_000);
    const cached = apiTokenCache.get(key);
    if (cached && cached.expiresAtSec - API_TOKEN_RENEW_MARGIN_SEC > nowSec) return cached.value;
    const host = new URL(base).host;
    const namespace = host === "exe.dev" ? undefined : `v0@${host}`;
    const exp = nowSec + API_TOKEN_TTL_SEC;
    const value = await signToken({
      privateKey: cred.privateKey,
      ...(namespace ? { namespace } : {}),
      permissions: { exp, cmds: [...API_TOKEN_CMDS] },
    });
    apiTokenCache.set(key, { value, expiresAtSec: exp });
    return value;
  };

  const execute = async (command: string, credOrToken: string, signal: AbortSignal, vmName?: string): Promise<ExeReply> => {
    const token = await resolveApiToken(credOrToken);
    let exit = 0;
    let legacy: Response | undefined;
    const binary = command === EXPORT_WORKSPACE_SH;
    const client = exedev({
      token,
      baseURL: base,
      fetch: async (input, init) => {
        const res = await fetcher(input, { ...init, redirect: "error" });
        const header = res.headers.get("x-exe-exit");
        if (header !== null) {
          exit = Number.parseInt(header, 10) || 0;
          if (vmName && res.ok && !res.headers.get("content-type")?.toLowerCase().includes("application/x-ndjson")) legacy = res.clone();
        }
        return res;
      },
    });
    try {
      if (vmName) {
        const result = await client.vm(vmName).ssh(command, binary ? { signal, maxOutputBytes: MAX_WORKSPACE_TRANSFER_BYTES } : { signal });
        return {
          status: 200,
          stdout: binary ? "" : result.stdout,
          stderr: result.stderr,
          exitCode: result.exitCode,
          stdoutBytes: result.stdoutBytes,
        };
      }
      const data = await client.exec(command, { signal });
      const code = asObject(Array.isArray(data) ? data.at(-1) : data)?.exit_code;
      return {
        status: 200,
        exitCode: typeof code === "number" ? code : exit,
        stdout: typeof data === "string" ? data : "",
        stderr: "",
        data,
      };
    } catch (error) {
      if (error instanceof ExeProtocolError && legacy)
        return binary
          ? { status: legacy.status, exitCode: exit, stdout: "", stderr: "", stdoutBytes: new Uint8Array(await legacy.arrayBuffer()) }
          : { status: legacy.status, exitCode: exit, stdout: await legacy.text(), stderr: "" };
      if (error instanceof ExeAPIError) return { status: error.status, exitCode: exit || 1, stdout: "", stderr: error.details().body };
      throw error;
    }
  };

  const tagVmBestEffort = async (vmName: string, credRaw: string, credKey: string, signal: AbortSignal): Promise<void> => {
    if (tagUnsupportedCredKeys.has(credKey)) return;
    try {
      const res = await execute(`tag ${vmName} pol-sbx`, credRaw, signal);
      if (res.status === 401 || res.status === 403 || res.status === 422) {
        tagUnsupportedCredKeys.add(credKey);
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
        const res = await execute(`rm ${vmName}`, tok, rmSignal.signal);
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
    const res = await execute("ls --json", token, signal);
    if (res.status >= 400 || res.exitCode !== 0) throw startFailure("list", res);
    const rows = asObject(res.data)?.vms;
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

  const revokeVmTokenBestEffort = (label: string, fallbackToken: string): Promise<void> => {
    if (!label) return Promise.resolve();
    const tok = readToken() ?? fallbackToken;
    if (!tok) return Promise.resolve();
    const signal = combineSignals(CLEANUP_TIMEOUT_MS);
    return execute(`ssh-key remove ${label}`, tok, signal.signal)
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => signal.cleanup());
  };

  const destroyEntry = (entry: SessionEntry): Promise<void> => {
    if (entry.idleTimer !== undefined) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = undefined;
    }
    entry.closed = true;
    entry.paused = false;
    const vmTokenLabel = entry.vmToken?.label ?? "";
    entry.vmToken = undefined;
    if (sessions.get(entry.sessionId) === entry) {
      sessions.delete(entry.sessionId);
    }
    const task = Promise.allSettled([
      closeSshDaemonConnection(entry.vmName),
      revokeVmTokenBestEffort(vmTokenLabel, entry.lastToken),
      removeVm(entry.vmName, entry.lastToken),
    ])
      .then(() => undefined)
      .finally(() => {
        if (closingBySession.get(entry.sessionId) === task) {
          closingBySession.delete(entry.sessionId);
        }
      });
    closingBySession.set(entry.sessionId, task);
    return task;
  };

  const pauseEntry = (entry: SessionEntry, token: string): Promise<void> => {
    if (entry.pausing) return entry.pausing;
    const guard = combineSignals(LIFECYCLE_TIMEOUT_MS, disposeController.signal);
    entry.pausing = closeSshDaemonConnection(entry.vmName)
      .then(() => execute(`pause ${entry.vmName}`, token, guard.signal))
      .then((res) => {
        if (res.status >= 400 || res.exitCode !== 0) throw startFailure("pause", res);
        entry.paused = true;
      })
      .finally(() => {
        guard.cleanup();
        entry.pausing = undefined;
      });
    return entry.pausing;
  };

  const retireIdleEntry = async (entry: SessionEntry, pause: boolean) => {
    const busy = () => entry.closed || disposed || entry.activeCount > 0 || entry.pins || (pause && entry.paused);
    if (busy()) return armIdleTimer(entry);
    if (opts.onBeforeIdleEvict) await Promise.resolve(opts.onBeforeIdleEvict(entry.sessionId)).catch(() => undefined);
    if (busy()) return armIdleTimer(entry);
    const token = readToken() ?? entry.lastToken;
    if (!pause || !token) return destroyEntry(entry);
    try {
      await pauseEntry(entry, token);
      armIdleTimer(entry);
    } catch {
      await destroyEntry(entry);
    }
  };

  const armIdleTimer = (entry: SessionEntry): void => {
    if (entry.idleTimer !== undefined) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = undefined;
    }
    if (entry.closed || disposed || entry.activeCount > 0 || entry.pins) return;
    const ttlMs = readIdleTtlMs();
    const pauseTtlMs = readPauseTtlMs();
    const elapsed = Math.max(0, Date.now() - entry.lastUsedAt);
    const pause = !entry.paused && pauseTtlMs > 0 && pauseTtlMs < ttlMs;
    entry.idleTimer = setTimeout(
      () => {
        entry.idleTimer = undefined;
        void retireIdleEntry(entry, pause);
      },
      Math.max(1, (pause ? pauseTtlMs : ttlMs) - elapsed),
    );
    entry.idleTimer.unref?.();
  };

  const readVmConfig = (allowNet?: boolean) => {
    const credential = parseExeCredential(readToken());
    if (!credential) throw new Error("exe.dev sandbox token is not configured");
    const configuredEgress = readLive(opts.egress) ?? "none";
    if (configuredEgress !== "integrations" && configuredEgress !== "none" && configuredEgress !== "all") {
      throw new Error(`unsupported exe.dev egress policy: ${String(configuredEgress)}`);
    }
    const egress: ExeEgressPolicy = allowNet === false ? "none" : configuredEgress;
    const wireEgress: "integrations" | "all" = egress === "all" ? "all" : "integrations";
    const rawIntegrations = readOpt(opts.integrations) ?? [];
    const integrations = egress === "none" ? [] : rawIntegrations.map((s) => s.trim()).filter((s) => INTEGRATION_NAME.test(s));
    const proxyCfg = readOpt(opts.ironProxy);
    const proxyEnv = egress === "none" ? {} : buildIronProxyEnv(proxyCfg);
    return {
      token: credential.raw,
      credential,
      credKey: credKeyOf(credential.raw),
      pool: readPool(),
      egress,
      wireEgress,
      integrations,
      proxyEnv,
    };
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
        reply = await copies.add(
          async () => {
            for (let attempt = 0; ; attempt++) {
              const res = await execute(`cp ${baseVm} ${vmName} ${poolFlag} --egress=${cfg.wireEgress}`, cfg.token, signal);
              if (res.status < 400 && res.exitCode === 0) return res;
              if (attempt < HOST_BUSY_MAX_RETRIES && isHostBusyReply(res) && !signal.aborted) {
                await delay(parseHostBusyDelayMs(res), undefined, { signal });
                continue;
              }
              return res;
            }
          },
          { signal },
        );
        if ((reply.status >= 400 || reply.exitCode !== 0) && missingVm(reply, baseVm)) {
          phase = "create";
          reply = await execute(flags.join(" "), cfg.token, signal);
        }
      } else {
        phase = "create";
        reply = await execute(flags.join(" "), cfg.token, signal);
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
    await tagVmBestEffort(vmName, cfg.token, cfg.credKey, signal);
    return vmName;
  };

  const runSshVmChecked = async (vmName: string, token: string, inner: string, signal: AbortSignal, label: string): Promise<ExeReply> => {
    for (let attempt = 0; ; attempt++) {
      const res = await execute(inner, token, signal, vmName);
      if (res.status < 400 && res.exitCode === 0) return res;
      if (attempt === 0 && (res.status === 502 || res.status === 504) && !signal.aborted) {
        await delay(200, undefined, { signal });
        continue;
      }
      throw startFailure(label, res);
    }
  };

  const ensureResumed = async (entry: SessionEntry, token: string, signal: AbortSignal): Promise<void> => {
    if (!entry.paused) return;
    const res = await execute(`resume ${entry.vmName}`, token, signal);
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
          await runSshVmChecked(vmName, cfg.token, ENSURE_WORKSPACE_SH, warmSignal.signal, "workspace");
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
        if (entry.activeCount || entry.pins || entry.closed) continue;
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

  const openSession = async (sessionId: string, cfg: ReturnType<typeof readVmConfig>, signal: AbortSignal): Promise<SessionEntry> => {
    const ensureOpen = () => {
      signal.throwIfAborted();
      if (disposed || booting.get(sessionId)?.closing) throw new Error("The cloud computer has closed.");
    };
    const ctx = withAbortSignal(signal, BACKGROUND_CONTEXT);
    const closing = closingBySession.get(sessionId);
    if (closing) await awaitWithContext(closing, ctx);
    const pausing = sessions.get(sessionId)?.pausing;
    if (pausing)
      await awaitWithContext(
        pausing.catch(() => undefined),
        ctx,
      );
    const entry = sessions.get(sessionId);
    if (entry && !entry.closed) {
      if (entry.egress === cfg.egress) {
        beginUse(entry);
        try {
          await ensureResumed(entry, cfg.token, signal);
          return entry;
        } catch (err) {
          endUse(entry);
          throw err;
        }
      }
      if (entry.activeCount) throw new SandboxCapacityError();
      await destroyEntry(entry);
    }
    while (
      warmingTasks.size &&
      sessions.size + standby.length + reserved >= readMaxSessions() &&
      !standby.some((vm) => vm.egress === cfg.egress || vm.egress === "none")
    )
      await awaitWithContext(Promise.race(warmingTasks), ctx);
    ensureOpen();
    const warm = claimStandby(cfg.egress);
    if (!warm) await reserve();
    const createdAt = warm?.createdAt ?? Date.now();
    let vmName = warm?.vmName;
    try {
      if (!vmName) {
        ensureOpen();
        vmName = await createVm(cfg, signal);
        ensureOpen();
        await runSshVmChecked(vmName, cfg.token, ENSURE_WORKSPACE_SH, signal, "workspace");
      }
      ensureOpen();
      const opened: SessionEntry = {
        sessionId,
        vmName,
        egress: warm?.egress ?? cfg.egress,
        lastToken: cfg.token,
        createdAt,
        lastUsedAt: Date.now(),
        activeCount: 1,
        pins: 0,
        paused: false,
        pausing: undefined,
        closed: false,
        idleTimer: undefined,
        hostMetaDigests: new Map(),
      };
      sessions.set(sessionId, opened);
      if (warm) void replenishStandby();
      return opened;
    } catch (err) {
      if (vmName) await removeVm(vmName, cfg.token);
      if (signal.aborted || err instanceof SandboxCapacityError) throw err;
      throw new Error("Couldn’t start the cloud computer. Try again.", { cause: err });
    } finally {
      if (!warm) reserved--;
    }
  };

  const acquireSession = async (
    sessionId: string,
    cfg: ReturnType<typeof readVmConfig>,
    timeoutMs: number,
    outerSignal?: AbortSignal,
  ): Promise<SessionEntry> => {
    disposeController.signal.throwIfAborted();
    outerSignal?.throwIfAborted();
    const guard = combineSignals(timeoutMs, outerSignal);
    const ctx = withAbortSignal(guard.signal, BACKGROUND_CONTEXT);
    try {
      let pending = booting.get(sessionId);
      while (pending?.controller.signal.aborted) {
        await awaitWithContext(
          pending.ready.catch(() => undefined),
          ctx,
        );
        guard.signal.throwIfAborted();
        disposeController.signal.throwIfAborted();
        pending = booting.get(sessionId);
      }
      if (!pending) {
        const controller = new AbortController();
        const ready = openSession(sessionId, cfg, controller.signal).finally(() => booting.delete(sessionId));
        pending = { controller, ready, waiters: 0 };
        booting.set(sessionId, pending);
      }
      pending.waiters++;
      try {
        const entry = await awaitWithContext(pending.ready, ctx);
        guard.signal.throwIfAborted();
        if (pending.closing || entry.closed || disposed || sessions.get(sessionId) !== entry)
          throw new Error("The cloud computer has closed.");
        if (entry.egress !== cfg.egress) throw new SandboxCapacityError();
        entry.lastToken = cfg.token;
        beginUse(entry);
        return entry;
      } finally {
        if (--pending.waiters === 0) {
          if (guard.signal.aborted) pending.controller.abort(guard.signal.reason);
          await pending.ready.then(endUse, () => undefined);
        }
      }
    } finally {
      guard.cleanup();
    }
  };

  function verifyBytes(path: string, expected: string) {
    return `digest=$(if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi < ${shellQuote(path)}) && test "\${digest%% *}" = "${expected}"`;
  }

  function stageGuards(paths: readonly string[]): string {
    const checks = new Set([WORKSPACE_ROOT]);
    for (const path of paths) {
      let current: string = WORKSPACE_ROOT;
      for (const part of path.slice(WORKSPACE_ROOT.length + 1).split("/")) {
        if (!part) continue;
        current += `/${part}`;
        checks.add(current);
      }
    }
    return Array.from(checks, (path) => `test ! -L ${shellQuote(path)}`).join(" && ");
  }

  async function matchingFiles(
    files: readonly {
      readonly absPath: string;
      readonly digest: string;
      readonly hostMeta: boolean;
      readonly reuseIfUnchanged: boolean;
    }[],
    send: (body: string) => Promise<ExeReply>,
  ) {
    const matches = new Set<number>();
    let script = "";
    let scriptBytes = 0;
    const flush = async () => {
      if (!script) return;
      for (const index of (await send(script)).stdout.split("\n")) {
        if (/^\d+$/.test(index)) matches.add(Number(index));
      }
      script = "";
      scriptBytes = 0;
    };
    for (const [i, file] of files.entries()) {
      if (!file.reuseIfUnchanged || file.hostMeta) continue;
      const path = shellQuote(file.absPath);
      const check = `if ${stageGuards([file.absPath])} && test -f ${path} && ${verifyBytes(file.absPath, file.digest)}; then echo ${i}; fi\n`;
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
    const queue = new PQueue({ concurrency: limit });
    queue.addEventListener("error", () => queue.clear(), { once: true });
    try {
      await queue.addAll(items.map((item, index) => () => send(item, index)));
    } finally {
      await queue.onPendingZero();
    }
  }

  function partsOf(data: Uint8Array): Buffer[] {
    const width = (STAGE_BASE64_CHUNK_BYTES * 3) / 4;
    const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    return Array.from({ length: Math.ceil(bytes.length / width) }, (_, index) => bytes.subarray(index * width, (index + 1) * width));
  }

  async function uploadParts(
    partDir: string,
    data: Uint8Array,
    list: (script: string) => Promise<ExeReply>,
    put: (script: string) => Promise<ExeReply>,
    limit: number,
  ): Promise<string> {
    const pdir = shellQuote(partDir);
    const parts = partsOf(data);
    const listed = await list(
      `umask 077 && test ! -L ${pdir} && mkdir -p ${pdir} && for f in ${pdir}/* ${pdir}/.[!.]* ${pdir}/..?*; do [ -e "$f" ] || [ -L "$f" ] || continue; case "\${f##*/}" in ${PART_GLOB}) if [ -f "$f" ] && [ ! -L "$f" ]; then printf '%s %s\\n' "\${f##*/}" "$(wc -c < "$f" | tr -d ' ')"; else rm -rf -- "$f"; fi ;; *) rm -rf -- "$f" ;; esac; done; true`,
    );
    const sizes = new Map<string, number>();
    for (const line of listed.stdout.split("\n")) {
      const m = /^(\d{6}) (\d+)$/.exec(line.trim());
      if (m?.[1] && m[2]) sizes.set(m[1], Number.parseInt(m[2], 10));
    }
    const missing = parts
      .map((chunk, index) => ({ name: String(index).padStart(6, "0"), chunk }))
      .filter(({ name, chunk }) => sizes.get(name) !== chunk.byteLength);
    await transferBatch(missing, Math.max(1, limit), ({ name, chunk }) => {
      const qPart = shellQuote(`${partDir}/${name}`);
      return put(
        `test ! -L ${pdir} && test ! -L ${qPart} && rm -f ${qPart} && (umask 077 && set -C && printf %s ${shellQuote(chunk.toString("base64"))} | base64 -d > ${qPart})`,
      );
    });
    return `test "$(ls -1 ${pdir} | wc -l | tr -d ' ')" = "${parts.length}" && for f in ${pdir}/${PART_GLOB}; do [ -f "$f" ] && [ ! -L "$f" ] || exit 1; done && cat ${pdir}/${PART_GLOB}`;
  }

  const hasSession = (sessionId: string, allowNet?: boolean): boolean => {
    const entry = sessions.get(sessionId.trim());
    const egress = allowNet === false ? "none" : (readLive(opts.egress) ?? "none");
    return !!entry && !entry.closed && !disposed && entry.egress === egress;
  };
  const resolveSshIdentity = (): string | undefined =>
    typeof opts.sshIdentityFile === "function" ? opts.sshIdentityFile() : opts.sshIdentityFile;

  const resolveKnownHosts = (): string | undefined =>
    typeof opts.sshKnownHostsFile === "function" ? opts.sshKnownHostsFile() : opts.sshKnownHostsFile;

  const hasSshTransport = (): boolean => Boolean(resolveSshIdentity() && resolveKnownHosts());

  const sshHostKeyAlias = (): string => opts.sshHostKeyAlias ?? `pol-sbx.${opts.sshDomain ?? "exe.xyz"}`;

  const getOrCreateSshConnection = (vmName: string): Connection => {
    const existing = sshDaemonConnections.get(vmName);
    if (existing) return existing;
    const identityFile = resolveSshIdentity();
    const knownHostsFile = resolveKnownHosts();
    if (!identityFile || !knownHostsFile) {
      throw new Error("SSH identity and known_hosts files are required for pi-env SSH transport");
    }
    const domain = opts.sshDomain ?? "exe.xyz";
    const connectOpts: SshConnectOptions = {
      host: `${vmName}.${domain}`,
      user: opts.sshUser ?? "exedev",
      identityFile,
      knownHostsFile,
      hostKeyAlias: sshHostKeyAlias(),
    };
    const connection = opts.createSshConnection ? opts.createSshConnection(connectOpts) : sshConnection(connectOpts).connection;
    sshDaemonConnections.set(vmName, connection);
    return connection;
  };

  let sshFallbackReported = false;
  const fallBackFromSsh = async (vmName: string, error: Error): Promise<void> => {
    await closeSshDaemonConnection(vmName);
    if (sshFallbackReported) return;
    sshFallbackReported = true;
    opts.onProviderFailure?.("ssh", "transport", 0, 1, stripControlChars(error.message).slice(0, 200) || undefined);
  };

  const openRootRemoteEnv = (vmName: string, sessionId: string): RemoteExecutionEnv =>
    new RemoteExecutionEnv({
      connection: getOrCreateSshConnection(vmName),
      id: `pol-xfer:${sessionId}`,
      cwd: WORKSPACE_ROOT,
    });

  const isLostRemoteError = (error: unknown): boolean =>
    isConnectionLost(error) || (error instanceof Error && isConnectionLost(error.cause));

  const execViaConnection = async (
    connection: Connection,
    argv: readonly string[],
    optsExec: {
      readonly signal: AbortSignal;
      readonly timeoutMs: number;
      readonly maxBytes?: number;
      readonly env?: Readonly<Record<string, string>>;
    },
  ): Promise<
    | { readonly ok: true; readonly reply: ExeReply }
    | { readonly ok: false; readonly error: Error; readonly connectionLost: boolean; readonly timedOut: boolean }
  > => {
    const maxBytes = optsExec.maxBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    const timeoutSec = Math.max(1, Math.ceil(optsExec.timeoutMs / 1_000));
    const controller = new AbortController();
    let timedOut = false;
    const onAbort = () => controller.abort(optsExec.signal.reason);
    if (optsExec.signal.aborted) {
      controller.abort(optsExec.signal.reason);
    } else {
      optsExec.signal.addEventListener("abort", onAbort, { once: true });
    }
    const timer = setTimeout(() => {
      if (controller.signal.aborted) return;
      timedOut = true;
      controller.abort();
    }, timeoutSec * 1_000);
    timer.unref?.();
    let stdout = "";
    let stderr = "";
    try {
      const { json } = await connection.request(
        "exec",
        {
          argv: [...argv],
          cwd: "/",
          inheritEnv: true,
          ...(optsExec.env ? { env: { ...optsExec.env } } : {}),
          timeoutMs: timeoutSec * 1_000,
        },
        {
          signal: controller.signal,
          onEvent: (event, payload) => {
            if (event.kind !== "output") return;
            const text = Buffer.from(payload.buffer, payload.byteOffset, payload.length).toString("utf8");
            if (event.stream === "stderr") {
              if (stderr.length <= maxBytes) stderr += text;
            } else if (stdout.length <= maxBytes) {
              stdout += text;
            }
          },
        },
      );
      return {
        ok: true,
        reply: {
          status: 200,
          exitCode: typeof json.exitCode === "number" ? json.exitCode : 0,
          stdout,
          stderr,
        },
      };
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      const code = asObject(err)?.code;
      const didTimeout = timedOut || code === "timeout";
      return {
        ok: false,
        error: err,
        connectionLost: !didTimeout && !optsExec.signal.aborted && isLostRemoteError(err),
        timedOut: didTimeout,
      };
    } finally {
      clearTimeout(timer);
      optsExec.signal.removeEventListener("abort", onAbort);
    }
  };

  const execRemoteSh = (
    remote: RemoteExecutionEnv,
    cmd: string,
    signal: AbortSignal,
    timeoutMs: number,
    maxBytes = DEFAULT_MAX_OUTPUT_BYTES,
  ) => execViaConnection(remote.connection, ["sh", "-c", cmd], { signal, timeoutMs, maxBytes });

  const ensureVmToken = async (
    entry: SessionEntry,
    cfg: ReturnType<typeof readVmConfig>,
    signal: AbortSignal,
  ): Promise<string | undefined> => {
    const nowSec = Math.floor(Date.now() / 1_000);
    if (entry.vmToken && entry.vmToken.expiresAtSec - VM_TOKEN_RENEW_MARGIN_SEC > nowSec) {
      return entry.vmToken.value;
    }
    if (vmTokenUnsupportedCredKeys.has(cfg.credKey)) return undefined;
    if (cfg.credential.kind === "ssh_private_key") {
      const domain = opts.sshDomain ?? "exe.xyz";
      const namespace = domain === "exe.xyz" ? undefined : `v0@${entry.vmName}.${domain}`;
      const exp = nowSec + VM_TOKEN_TTL_SEC;
      try {
        const value = await signToken({
          privateKey: cfg.credential.privateKey,
          vm: entry.vmName,
          ...(namespace ? { namespace } : {}),
          permissions: { exp },
        });
        entry.vmToken = { value, expiresAtSec: exp, label: "" };
        return value;
      } catch {
        vmTokenUnsupportedCredKeys.add(cfg.credKey);
        return undefined;
      }
    }
    const label = `pol-xfer-${entry.vmName}`;
    try {
      const res = await execute(`ssh-key generate-api-key --vm=${entry.vmName} --label=${label} --exp=2h --json`, cfg.token, signal);
      if (res.status >= 400 || res.exitCode !== 0) {
        vmTokenUnsupportedCredKeys.add(cfg.credKey);
        return undefined;
      }
      let token = typeof asObject(res.data)?.token === "string" ? String(asObject(res.data)?.token) : undefined;
      if (!token && res.stdout.trim()) {
        try {
          const parsed = asObject(JSON.parse(res.stdout));
          if (typeof parsed?.token === "string") token = parsed.token;
        } catch {
          token = undefined;
        }
      }
      if (!token) {
        vmTokenUnsupportedCredKeys.add(cfg.credKey);
        return undefined;
      }
      entry.vmToken = { value: token, expiresAtSec: nowSec + VM_TOKEN_TTL_SEC, label };
      return token;
    } catch {
      signal.throwIfAborted();
      vmTokenUnsupportedCredKeys.add(cfg.credKey);
      return undefined;
    }
  };

  const cleanupBridge = async (
    vmName: string,
    token: string,
    files: { readonly portFile: string; readonly pidFile: string; readonly scriptFile: string; readonly targetPath?: string },
  ): Promise<void> => {
    const qPort = shellQuote(files.portFile);
    const qPid = shellQuote(files.pidFile);
    const qScript = shellQuote(files.scriptFile);
    const rmTarget = files.targetPath ? ` ${shellQuote(files.targetPath)}` : "";
    const cmd = `if [ -f ${qPid} ]; then pid="$(cat ${qPid} 2>/dev/null | tr -d ' \\n')"; case "$pid" in ''|*[!0-9]*) ;; *) kill -TERM "$pid" 2>/dev/null || true; sleep 0.05; kill -KILL "$pid" 2>/dev/null || true ;; esac; fi; rm -f ${qPort} ${qPid} ${qScript}${rmTarget}`;
    await execute(cmd, token, AbortSignal.timeout(CLEANUP_TIMEOUT_MS), vmName).catch(() => undefined);
  };

  const launchBridge = async (
    entry: SessionEntry,
    cfg: ReturnType<typeof readVmConfig>,
    mode: "PUT" | "GET",
    targetPath: string,
    expectedBytes: number,
    expectedSha256: string,
    signal: AbortSignal,
  ): Promise<
    | {
        readonly url: string;
        readonly secret: string;
        readonly vmToken: string;
        readonly portFile: string;
        readonly pidFile: string;
        readonly scriptFile: string;
      }
    | undefined
  > => {
    const vmToken = await ensureVmToken(entry, cfg, signal);
    if (!vmToken) return undefined;
    const secret = randomBytes(32).toString("hex");
    const bridgeId = randomUUID().replace(/-/g, "").slice(0, 12);
    const portFile = `/tmp/.pol-br-${bridgeId}.port`;
    const pidFile = `/tmp/.pol-br-${bridgeId}.pid`;
    const scriptFile = `/tmp/.pol-br-${bridgeId}.mjs`;
    const qPort = shellQuote(portFile);
    const qPid = shellQuote(pidFile);
    const qScript = shellQuote(scriptFile);
    const ports = Array.from({ length: 5 }, () => 3_100 + randomInt(6_800));
    const scriptB64 = Buffer.from(
      buildBridgeScript(mode, targetPath, secret, expectedBytes, expectedSha256, ports, portFile, scriptFile, pidFile),
      "utf8",
    ).toString("base64");
    const launchCmd = `umask 077 && test ! -L ${qPort} && test ! -L ${qPid} && test ! -L ${qScript} && rm -f ${qPort} ${qPid} ${qScript} && (set -C && printf %s ${shellQuote(scriptB64)} | base64 -d > ${qScript}) && { node ${qScript} </dev/null >/dev/null 2>&1 & printf '%s\\n' "$!" > ${qPid}; i=0; while [ ! -s ${qPort} ] && [ $i -lt 40 ]; do sleep 0.05; i=$((i+1)); done; cat ${qPort} && rm -f ${qPort}; }`;
    const reply = await execute(launchCmd, cfg.token, signal, entry.vmName).catch((err) => {
      signal.throwIfAborted();
      return { status: 500, exitCode: 1, stdout: "", stderr: err instanceof Error ? err.message : String(err) };
    });
    const portText = reply.stdout.trim();
    if (reply.status >= 400 || reply.exitCode !== 0 || !/^\d{4,5}$/.test(portText)) {
      await cleanupBridge(entry.vmName, cfg.token, { portFile, pidFile, scriptFile });
      return undefined;
    }
    const domain = opts.sshDomain ?? "exe.xyz";
    return {
      url: `https://${entry.vmName}.${domain}:${portText}/xfer`,
      secret,
      vmToken,
      portFile,
      pidFile,
      scriptFile,
    };
  };

  const bridgePut = async (
    entry: SessionEntry,
    cfg: ReturnType<typeof readVmConfig>,
    targetPath: string,
    source: FilePullSource,
    expectedSha256: string,
    signal: AbortSignal,
  ): Promise<boolean> => {
    const byteLength = source instanceof Uint8Array ? source.byteLength : source.size;
    const bridge = await launchBridge(entry, cfg, "PUT", targetPath, byteLength, expectedSha256, signal);
    if (!bridge) return false;
    let ok = false;
    const limit = bridgeDeadline(signal, bridgeBudgetMs(byteLength));
    try {
      const bodyInit: RequestInit & { duplex?: "half" } =
        source instanceof Uint8Array
          ? { body: source.slice() }
          : {
              body: Readable.toWeb(createReadStream(source.filePath)) as ReadableStream<Uint8Array>,
              duplex: "half",
            };
      const res = await fetcher(bridge.url, {
        method: "PUT",
        headers: {
          "X-Exedev-Authorization": `Bearer ${bridge.vmToken}`,
          "X-Pol-Bridge-Token": bridge.secret,
          "Content-Type": "application/octet-stream",
          "Content-Length": String(byteLength),
        },
        ...bodyInit,
        redirect: "error",
        signal: limit.signal,
      });
      if (res.ok) {
        ok = true;
        return true;
      }
      await res.body?.cancel().catch(() => undefined);
      return false;
    } catch {
      signal.throwIfAborted();
      return false;
    } finally {
      limit.cleanup();
      if (!ok) {
        await cleanupBridge(entry.vmName, cfg.token, {
          portFile: bridge.portFile,
          pidFile: bridge.pidFile,
          scriptFile: bridge.scriptFile,
          targetPath,
        });
      }
    }
  };

  const bridgeGet = async (
    entry: SessionEntry,
    cfg: ReturnType<typeof readVmConfig>,
    targetPath: string,
    signal: AbortSignal,
  ): Promise<Uint8Array | undefined> => {
    const bridge = await launchBridge(entry, cfg, "GET", targetPath, 0, "", signal);
    if (!bridge) return undefined;
    let ok = false;
    const limit = bridgeDeadline(signal, BRIDGE_CONNECT_MS);
    try {
      const res = await fetcher(bridge.url, {
        method: "GET",
        headers: {
          "X-Exedev-Authorization": `Bearer ${bridge.vmToken}`,
          "X-Pol-Bridge-Token": bridge.secret,
        },
        redirect: "error",
        signal: limit.signal,
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        return undefined;
      }
      const declared = Number.parseInt(res.headers.get("content-length") ?? "", 10);
      limit.arm(bridgeBudgetMs(declared > 0 ? Math.min(declared, MAX_WORKSPACE_TRANSFER_BYTES) : MAX_WORKSPACE_TRANSFER_BYTES));
      const data = new Uint8Array(await res.arrayBuffer());
      if (!data.byteLength || data.byteLength > MAX_WORKSPACE_TRANSFER_BYTES) return undefined;
      ok = true;
      return data;
    } catch {
      signal.throwIfAborted();
      return undefined;
    } finally {
      limit.cleanup();
      if (!ok) {
        await cleanupBridge(entry.vmName, cfg.token, {
          portFile: bridge.portFile,
          pidFile: bridge.pidFile,
          scriptFile: bridge.scriptFile,
          targetPath,
        });
      }
    }
  };

  const execDetachedViaHttp = async (
    vmName: string,
    req: SandboxExecRequest,
    mergedEnv: Readonly<Record<string, string>>,
    token: string,
    guard: ReturnType<typeof combineSignals>,
    maxBytes: number,
  ): Promise<SandboxExecResult> => {
    const id = randomUUID().replace(/-/g, "").slice(0, 12);
    const ext = req.language === "js" ? "mjs" : req.language === "py" ? "py" : "sh";
    const bin = req.language === "js" ? "node" : req.language === "py" ? "python3" : "sh";
    const runDir = `/tmp/.pol-d-${id}`;
    const scriptPath = `/tmp/.pol-d-${id}.${ext}`;
    const outPath = `${runDir}/run.out`;
    const errPath = `${runDir}/run.err`;
    const rcPath = `${runDir}/rc`;
    const rcTmp = `${rcPath}.tmp`;
    const pidPath = `${runDir}/pid`;
    const qRunDir = shellQuote(runDir);
    const qScript = shellQuote(scriptPath);
    const qOut = shellQuote(outPath);
    const qErr = shellQuote(errPath);
    const qRc = shellQuote(rcPath);
    const qRcTmp = shellQuote(rcTmp);
    const qPid = shellQuote(pidPath);
    const b64 = Buffer.from(req.code, "utf8").toString("base64");
    const exports = Object.entries(mergedEnv)
      .filter(([k]) => ENV_KEY.test(k))
      .map(([k, v]) => `export ${k}=${shellQuote(v)}`)
      .join("; ");
    const cwd = req.cwd ?? WORKSPACE_ROOT;
    const prefix = exports ? `${exports}; ` : "";
    const runnerBody = `${prefix}${ENSURE_WORKSPACE_SH} && cd ${shellQuote(cwd)} && ${bin} ${qScript}`;
    const innerRunner = [
      "__done=0",
      `write_rc() { if [ "$__done" = "0" ]; then __done=1; printf %s "$1" > ${qRcTmp} && mv -f ${qRcTmp} ${qRc}; rm -f ${qScript}; fi; }`,
      "trap 'write_rc 143; exit 143' TERM",
      "trap 'write_rc 130; exit 130' INT",
      "trap '__rc=$?; write_rc \"$__rc\"' EXIT",
      `{ ${runnerBody}; } > ${qOut} 2> ${qErr}`,
      "__rc=$?",
      'write_rc "$__rc"',
      'exit "$__rc"',
    ].join("; ");
    const qInner = shellQuote(innerRunner);
    const spawnJs = `const{spawn}=require("node:child_process"),fs=require("node:fs");const c=spawn("sh",["-c",process.argv[1]],{detached:true,stdio:"ignore"});if(!c.pid)process.exit(1);try{fs.writeFileSync(process.argv[2],c.pid+"\\n",{flag:"wx",mode:0o600})}catch(e){try{process.kill(-c.pid,"SIGKILL")}catch{}throw e}c.unref();`;
    const launchCmd = `umask 077 && test ! -L ${qRunDir} && mkdir -m 700 ${qRunDir} && test ! -L ${qScript} && rm -f ${qScript} && (set -C && printf %s ${shellQuote(b64)} | base64 -d > ${qScript}) && node -e ${shellQuote(spawnJs)} ${qInner} ${qPid}`;
    let completed = false;
    try {
      const started = await execute(launchCmd, token, guard.signal, vmName);
      if (started.status >= 400 || started.exitCode !== 0) throw startFailure("command", started);
      for (;;) {
        const poll = await execute(`if [ -f ${qRc} ]; then echo "DONE:$(cat ${qRc})"; else echo "RUN"; fi`, token, guard.signal, vmName);
        if (poll.status >= 400 || poll.exitCode !== 0) throw startFailure("command", poll);
        const line = poll.stdout.trim();
        if (line.startsWith("DONE:")) {
          const exitCode = Number.parseInt(line.slice(5), 10) || 0;
          const [outRes, errRes] = await Promise.all([
            execute(`head -c ${maxBytes + 1} ${qOut} 2>/dev/null || true`, token, guard.signal, vmName),
            execute(`head -c ${maxBytes + 1} ${qErr} 2>/dev/null || true`, token, guard.signal, vmName),
          ]);
          completed = true;
          return {
            stdout: clampOutput(outRes.stdout, maxBytes),
            stderr: clampOutput(errRes.stdout, maxBytes),
            exitCode,
            sandboxId: vmName,
          };
        }
        await delay(DETACHED_POLL_INTERVAL_MS, undefined, { signal: guard.signal });
      }
    } finally {
      const killJs = `const fs=require("node:fs");const raw=fs.readFileSync(process.argv[1],"utf8").trim();if(/^[0-9]+$/.test(raw)){const p=Number(raw);if(Number.isSafeInteger(p)&&p>1){for(const s of ["SIGTERM","SIGKILL"]){try{process.kill(-p,s)}catch{}try{process.kill(p,s)}catch{}if(s==="SIGTERM")Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,100)}}}`;
      const killPart = completed ? "" : `if [ -f ${qPid} ]; then node -e ${shellQuote(killJs)} ${qPid} 2>/dev/null || true; fi; `;
      const cleanupCmd = `${killPart}rm -rf ${qRunDir} ${qScript}`;
      await execute(cleanupCmd, token, AbortSignal.timeout(CLEANUP_TIMEOUT_MS), vmName).catch(() => undefined);
    }
  };

  async function openExecutionEnv(envOpts: SandboxOpenEnvOptions, root?: string): Promise<ExecutionEnv> {
    const identityFile = resolveSshIdentity();
    const knownHostsFile = resolveKnownHosts();
    if (!identityFile || !knownHostsFile) {
      throw new Error("SSH identity and known_hosts files are required for pi-env SSH transport");
    }
    if (root !== undefined && !/^\/workspace\/bots\/\.task-ag_[a-f0-9]{16}$/.test(root)) throw new Error("Invalid writing workspace.");
    const cfg = readVmConfig(root ? undefined : envOpts.allowNet);
    const entry = await acquireSession(envOpts.sessionId, cfg, envOpts.timeoutMs ?? LIFECYCLE_TIMEOUT_MS, envOpts.signal);
    endUse(entry);
    let connection: Connection;
    if (root) {
      const domain = opts.sshDomain ?? "exe.xyz";
      const connectOpts: SshConnectOptions = {
        host: `${entry.vmName}.${domain}`,
        user: opts.sshUser ?? "exedev",
        identityFile,
        knownHostsFile,
        hostKeyAlias: sshHostKeyAlias(),
      };
      connection = new Connection({
        command: ["ssh", ...sshArguments(connectOpts), "/usr/local/bin/pol-offline", root, WORKSPACE_ROOT, "/usr/local/bin/pi-env"],
      });
    } else {
      connection = getOrCreateSshConnection(entry.vmName);
    }
    const mergedShellEnv: Record<string, string> = root ? {} : { ...envOpts.shellEnv, ...cfg.proxyEnv };
    const hasShellEnv = Object.keys(mergedShellEnv).length > 0;
    return createPiDaemonExecutionEnv({
      connection,
      sessionId: envOpts.sessionId,
      realWorkspaceRoot: WORKSPACE_ROOT,
      local: false,
      ...(envOpts.cwd ? { cwd: envOpts.cwd } : {}),
      ...(envOpts.teamScope ? { teamScope: envOpts.teamScope } : {}),
      ...(envOpts.defaultTimeoutMs !== undefined
        ? { defaultTimeoutMs: envOpts.defaultTimeoutMs }
        : envOpts.timeoutMs !== undefined
          ? { defaultTimeoutMs: envOpts.timeoutMs }
          : {}),
      ...(hasShellEnv ? { shellEnv: mergedShellEnv } : {}),
      ...(envOpts.onActivity ? { onActivity: envOpts.onActivity } : {}),
      closeConnectionOnCleanup: Boolean(root),
    });
  }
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
          entry.vmToken = undefined;
          void closeSshDaemonConnection(entry.vmName);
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
      entry.pins++;
      endUse(entry);
    },
    releaseSession(sessionId) {
      const entry = sessions.get(sessionId.trim());
      if (!entry) return;
      if (entry.pins) entry.pins--;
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

      const timedOut = (sandboxId?: string) => ({
        stdout: "",
        stderr: `sandbox timed out after ${req.timeoutMs}ms`,
        exitCode: 124,
        timedOut: true,
        ...(sandboxId ? { sandboxId } : {}),
      });
      let entry: SessionEntry | undefined;
      if (sessionId) {
        try {
          entry = await acquireSession(sessionId, cfg, req.timeoutMs, req.signal);
        } catch (err) {
          if (!req.signal?.aborted && err instanceof Error && err.message === timedOut().stderr) return timedOut();
          throw err;
        }
      } else await reserve();

      const guard = combineSignals(req.timeoutMs, req.signal);
      let vmName = entry?.vmName;
      try {
        vmName ??= await createVm(cfg, guard.signal);
        if (entry && hasSshTransport()) {
          const remote = openRootRemoteEnv(vmName, entry.sessionId);
          const runId = randomUUID().replace(/-/g, "").slice(0, 8);
          const ext = req.language === "js" ? "mjs" : req.language === "py" ? "py" : "sh";
          const bin = req.language === "js" ? "node" : req.language === "py" ? "python3" : "sh";
          const scriptPath = `/tmp/.pol-run-${runId}.${ext}`;
          const ctx = withAbortSignal(guard.signal, BACKGROUND_CONTEXT);
          const wrote = await remote.writeFile(scriptPath, req.code, ctx);
          if (!wrote.ok) {
            if (guard.didTimeout() || (wrote.error.code === "aborted" && !req.signal?.aborted)) return timedOut(vmName);
            if (isLostRemoteError(wrote.error)) await closeSshDaemonConnection(vmName);
            throw wrote.error;
          }
          const cwd = req.cwd ?? WORKSPACE_ROOT;
          const runRes = await execViaConnection(
            remote.connection,
            [
              "sh",
              "-c",
              `${ENSURE_WORKSPACE_SH} && cd ${shellQuote(cwd)} && { ${bin} ${shellQuote(scriptPath)}; __rc=$?; rm -f ${shellQuote(scriptPath)}; exit $__rc; }`,
            ],
            {
              env: mergedEnv,
              signal: guard.signal,
              timeoutMs: req.timeoutMs,
              maxBytes,
            },
          );
          if (!runRes.ok) {
            await remote.remove(scriptPath, { force: true }, BACKGROUND_CONTEXT).catch(() => undefined);
            if (runRes.timedOut || guard.didTimeout()) return timedOut(vmName);
            if (asObject(runRes.error)?.code === "aborted" && req.signal?.aborted) throw req.signal.reason ?? runRes.error;
            if (runRes.connectionLost) await closeSshDaemonConnection(vmName);
            throw runRes.error;
          }
          return {
            stdout: clampOutput(runRes.reply.stdout, maxBytes),
            stderr: clampOutput(runRes.reply.stderr, maxBytes),
            exitCode: runRes.reply.exitCode,
            sandboxId: vmName,
          };
        }
        if (entry && req.detached) {
          return await execDetachedViaHttp(vmName, req, mergedEnv, cfg.token, guard, maxBytes);
        }
        const runId = entry ? randomUUID().replace(/-/g, "").slice(0, 8) : undefined;
        const result = await execute(buildRemoteCommand(req, mergedEnv, runId), cfg.token, guard.signal, vmName);
        if (result.status >= 400) throw startFailure("command", result);
        return {
          stdout: clampOutput(result.stdout, maxBytes),
          stderr: clampOutput(result.stderr, maxBytes),
          exitCode: result.exitCode,
          sandboxId: vmName,
        };
      } catch (error) {
        if (guard.didTimeout()) return timedOut(vmName);
        throw error;
      } finally {
        guard.cleanup();
        if (entry) endUse(entry);
        else {
          reserved--;
          if (vmName) await removeVm(vmName, cfg.token);
        }
      }
    },

    isSessionPaused(sessionId: string): boolean {
      const entry = sessions.get(sessionId.trim());
      return Boolean(entry && !entry.closed && (entry.paused || entry.pausing));
    },

    async pauseSession(sessionId: string): Promise<void> {
      const key = sessionId.trim();
      if (!key) return;
      const entry = sessions.get(key);
      if (!entry || entry.closed || entry.paused) return;
      if (entry.pins > 1 || entry.activeCount) {
        if (entry.pins) entry.pins--;
        return;
      }
      const tok = readToken() ?? entry.lastToken;
      if (!tok) throw new Error("exe.dev sandbox token is not configured");
      beginUse(entry);
      try {
        await pauseEntry(entry, tok);
      } finally {
        if (entry.pins) entry.pins--;
        endUse(entry);
      }
    },

    async stageFiles(
      sessionId: string,
      files: readonly SandboxStagedFile[],
      timeoutMs: number,
      signal?: AbortSignal,
      allowNet?: boolean,
      openPull?: FilePull,
    ): Promise<void> {
      const key = sessionId.trim();
      if (!key) throw new Error("stageFiles requires a non-empty sessionId");
      if (files.length === 0) return;
      const clearPaths = [...new Set(files.flatMap((file) => file.clearDirs ?? []))].map((dir) => resolveSandboxFilePath(dir).absPath);
      const ensurePaths = [...new Set(files.flatMap((file) => file.ensureDirs ?? []))].map((dir) => resolveSandboxFilePath(dir).absPath);
      const preparePaths = [...clearPaths, ...ensurePaths];
      const cleared = (path: string) => clearPaths.some((dir) => path === dir || path.startsWith(`${dir}/`));
      const preparedFiles = files.map((file) => {
        const path = resolveSandboxFilePath(file.path);
        const size =
          file.size ?? (file.filePath && file.bytes.byteLength === 0 ? (statSync(file.filePath).size ?? 0) : file.bytes.byteLength);
        const digest =
          file.sha256 ?? (file.filePath && file.bytes.byteLength === 0 ? sha256FilePathSync(file.filePath) : sha256HexOf(file.bytes));
        return {
          ...path,
          bytes: file.bytes,
          ...(file.filePath ? { filePath: file.filePath } : {}),
          size,
          digest,
          hostMeta: isHostMetaPath(path.relPath),
          reuseIfUnchanged: file.reuseIfUnchanged === true && !cleared(path.absPath),
        };
      });
      const shouldPack = files.some(
        (file) => file.clearDirs !== undefined || file.ensureDirs !== undefined || file.path.startsWith(".pol/"),
      );
      const effectiveAllowNet = allowNet === false || sessions.get(key)?.egress === "none" ? false : allowNet;
      const cfg = readVmConfig(effectiveAllowNet);
      const entry = await acquireSession(key, cfg, timeoutMs, signal);
      const guard = combineSignals(timeoutMs, signal);
      const send = (body: string, activeSignal = guard.signal) =>
        runSshVmChecked(entry.vmName, cfg.token, body, activeSignal, "stageFiles");
      try {
        for (const path of entry.hostMetaDigests.keys()) {
          if (cleared(path)) entry.hostMetaDigests.delete(path);
        }
        const unique = new Set(preparedFiles.map((item) => item.absPath)).size === preparedFiles.length;
        const runStageViaPiEnv = async (): Promise<boolean> => {
          if (!hasSshTransport()) return false;
          const runPreWrite = async (cmd: string) => {
            let lost: Error | undefined;
            for (let attempt = 0; attempt < 2; attempt++) {
              const remote = openRootRemoteEnv(entry.vmName, entry.sessionId);
              const res = await execRemoteSh(remote, cmd, guard.signal, timeoutMs);
              if (res.ok) return { remote, reply: res.reply };
              if (guard.signal.aborted) throw guard.signal.reason ?? res.error;
              if (!res.connectionLost) return undefined;
              lost = res.error;
              await closeSshDaemonConnection(entry.vmName);
            }
            if (lost) await fallBackFromSsh(entry.vmName, lost);
            return undefined;
          };
          const probe = await runPreWrite(ENSURE_WORKSPACE_SH);
          if (!probe || probe.reply.exitCode !== 0) return false;
          const remote = probe.remote;
          const sshSend = async (script: string): Promise<ExeReply> => {
            const res = await execRemoteSh(remote, script, guard.signal, timeoutMs);
            if (!res.ok) throw res.error;
            if (res.reply.exitCode !== 0) throw startFailure("stageFiles", res.reply);
            return res.reply;
          };
          const matches = unique ? await matchingFiles(preparedFiles, sshSend) : new Set<number>();
          const pending = preparedFiles.filter((file, index) =>
            file.hostMeta
              ? !unique || !file.reuseIfUnchanged || entry.hostMetaDigests.get(file.absPath) !== file.digest
              : !matches.has(index),
          );
          if (pending.length === 0 && preparePaths.length === 0) return true;
          const staged = [
            ...pending
              .reduce((map, item) => {
                map.delete(item.absPath);
                map.set(item.absPath, item);
                return map;
              }, new Map<string, (typeof preparedFiles)[number]>())
              .values(),
          ].map((item) => {
            const stage = `${item.dirPath}/.pol-stage-${randomUUID()}`;
            return { ...item, stage, temp: shellQuote(stage), dest: shellQuote(item.absPath) };
          });
          const clearPart = clearPaths.length ? ` && rm -rf -- ${clearPaths.map(shellQuote).join(" ")}` : "";
          const dirs = [...new Set([...ensurePaths, ...staged.map((item) => item.dirPath)])].map(shellQuote);
          const mkdirPart = dirs.length ? ` && mkdir -p ${dirs.join(" ")}` : "";
          const touchPart = staged.length ? ` && umask 077 && set -C && ${staged.map((item) => `: > ${item.temp}`).join(" && ")}` : "";
          const prepGuards = stageGuards([...preparePaths, ...staged.map((item) => item.absPath), ...staged.map((item) => item.stage)]);
          await sshSend(`${prepGuards} && ${ENSURE_WORKSPACE_SH}${clearPart}${mkdirPart}${touchPart}`);
          const ctx = withAbortSignal(guard.signal, BACKGROUND_CONTEXT);
          try {
            await transferBatch(staged, Math.min(4, staged.length || 1), async (item) => {
              const canStreamPull =
                Boolean(openPull) &&
                entry.egress === "all" &&
                effectiveAllowNet !== false &&
                Boolean(item.filePath) &&
                item.size > STREAM_PULL_MIN_BYTES &&
                /^(?:bots\/[^/]+\/)?inputs\//.test(item.relPath);
              let pulled = false;
              if (canStreamPull && openPull && item.filePath) {
                const ticket = openPull({ filePath: item.filePath, size: item.size, sha256: item.digest });
                try {
                  const header = shellQuote(`Authorization: Bearer ${ticket.token}`);
                  const source = shellQuote(`${ticket.url}/archive`);
                  const maxSec = Math.max(90, Math.ceil(transferTimeout(item.size, timeoutMs) / 1000));
                  const read = `curl -q -fsS --max-time ${maxSec} --max-filesize ${item.size} -H ${header} ${source}`;
                  const res = await execRemoteSh(
                    remote,
                    `${stageGuards([item.absPath, item.stage])} && if ${read} > ${item.temp}; then echo ready; else rm -f ${item.temp}; fi`,
                    guard.signal,
                    Math.max(timeoutMs, maxSec * 1000),
                  );
                  guard.signal.throwIfAborted();
                  if (res.ok && res.reply.exitCode === 0 && res.reply.stdout.trim() === "ready") {
                    pulled = true;
                  }
                } finally {
                  ticket.release();
                }
              }
              if (!pulled) {
                const wrote = await remote.writeFile(item.stage, readStagedBytes(item), ctx);
                if (!wrote.ok) throw wrote.error;
              }
              await sshSend(
                `${stageGuards([item.absPath, item.stage])} && chmod 600 ${item.temp} && ${verifyBytes(item.stage, item.digest)} && test ! -d ${item.dest} && mv -f ${item.temp} ${item.dest}`,
              );
            });
          } catch (err) {
            if (staged.length) {
              await execRemoteSh(
                remote,
                `rm -f ${staged.map((item) => item.temp).join(" ")}`,
                AbortSignal.timeout(CLEANUP_TIMEOUT_MS),
                CLEANUP_TIMEOUT_MS,
              ).catch(() => undefined);
            }
            throw err;
          }
          for (const item of pending) {
            if (item.hostMeta) entry.hostMetaDigests.set(item.absPath, item.digest);
          }
          return true;
        };
        if (await runStageViaPiEnv()) return;

        const matches = unique ? await matchingFiles(preparedFiles, send) : new Set<number>();
        const pending = preparedFiles.filter((file, index) =>
          file.hostMeta
            ? !unique || !file.reuseIfUnchanged || entry.hostMetaDigests.get(file.absPath) !== file.digest
            : !matches.has(index),
        );
        if (pending.length === 0 && preparePaths.length === 0) return;
        const recordHostMeta = () => {
          for (const item of pending) {
            if (item.hostMeta) entry.hostMetaDigests.set(item.absPath, item.digest);
          }
        };

        type PreparedFile = (typeof preparedFiles)[number];
        const rawChunkBytes = (STAGE_BASE64_CHUNK_BYTES * 3) / 4;
        const encode = (item: PreparedFile) => {
          const pull =
            entry.egress === "all" &&
            effectiveAllowNet !== false &&
            /^(?:bots\/[^/]+\/)?inputs\//.test(item.relPath) &&
            item.size > rawChunkBytes
              ? openPull
              : undefined;
          const isLarge = item.size > rawChunkBytes;
          const isDiskLarge = Boolean(item.filePath && item.size > STREAM_PULL_MIN_BYTES);
          const rawBytes = isDiskLarge ? undefined : readStagedBytes(item);
          const gz =
            !pull && rawBytes && (isLarge || (shouldPack && item.size > 128)) ? gzipSync(rawBytes, { level: isLarge ? 6 : 9 }) : undefined;
          const gzipped = gz !== undefined && (isLarge ? gz.byteLength < item.size * 0.95 : gz.byteLength < item.size);
          const data = gzipped ? gz : rawBytes;
          const dataLen = data ? data.byteLength : item.size;
          const inline = data && data.byteLength <= (BUNDLE_SINGLE_FILE_MAX_B64 * 3) / 4 ? Buffer.from(data).toString("base64") : "";
          const stage = `${item.dirPath}/.pol-stage-${randomUUID()}`;
          const temp = shellQuote(stage);
          const dest = shellQuote(item.absPath);
          const commit = `${verifyBytes(stage, item.digest)} && test ! -d ${dest} && mv -f ${temp} ${dest}`;
          return { ...item, stage, temp, data, dataLen, inline, gzipped, commit, pull };
        };
        type EncodedEntry = ReturnType<typeof encode>;
        const writeInline = (item: EncodedEntry) =>
          `printf %s ${shellQuote(item.inline)} | base64 -d${item.gzipped ? " | gzip -dc" : ""} > ${item.temp} && ${item.commit}`;

        const stageChunkedFile = async (item: EncodedEntry, perFileLimit: number) => {
          const { temp, stage, gzipped, commit } = item;
          const upload = gzipped ? `${stage}.gz` : stage;
          const dest = shellQuote(upload);
          const guards = stageGuards([item.absPath, stage, upload]);
          const guardedSend = (script: string, activeSignal = guard.signal) => send(`${guards} && ${script}`, activeSignal);
          const setup = `${ENSURE_WORKSPACE_SH} && mkdir -p ${shellQuote(item.dirPath)} && umask 077 && set -C`;
          const partKey = sha256HexOf(Buffer.from(`${item.absPath}\0${item.digest}`, "utf8")).slice(0, 32);
          const partDir = `/tmp/.pol-parts-${partKey}${gzipped ? "-gz" : ""}`;
          const pdir = shellQuote(partDir);
          let assembling = false;
          try {
            if (item.data && item.data.byteLength <= rawChunkBytes) {
              await guardedSend(`${setup} && ${writeInline(item)}`);
              return;
            }
            const pullSource: FilePullSource = item.filePath
              ? { filePath: item.filePath, size: item.size, sha256: item.digest }
              : readStagedBytes(item);
            if (item.pull) {
              const ticket = item.pull(pullSource);
              try {
                const header = shellQuote(`Authorization: Bearer ${ticket.token}`);
                const source = shellQuote(`${ticket.url}/archive`);
                const maxSec = Math.max(90, Math.ceil(transferTimeout(item.size, timeoutMs) / 1000));
                const read = `curl -q -fsS --max-time ${maxSec} --max-filesize ${item.size} -H ${header} ${source}`;
                const result = await guardedSend(`${setup} && if ${read} > ${temp}; then echo ready; else rm -f ${temp}; fi`);
                guard.signal.throwIfAborted();
                if (result.stdout.trim() === "ready") {
                  await guardedSend(commit);
                  return;
                }
              } finally {
                ticket.release();
              }
            }
            if (item.size >= BRIDGE_MIN_BYTES && (entry.egress !== "all" || effectiveAllowNet === false || !openPull)) {
              await guardedSend(`${setup} && : > ${temp}`);
              const putOk = await bridgePut(entry, cfg, stage, pullSource, item.digest, guard.signal);
              if (putOk) {
                await guardedSend(commit);
                return;
              }
              await guardedSend(`rm -f ${temp}`, AbortSignal.timeout(CLEANUP_TIMEOUT_MS)).catch(() => undefined);
            }
            const partPayload = item.data ?? readStagedBytes(item);
            const assemble = await uploadParts(
              partDir,
              partPayload,
              guardedSend,
              (script) => send(`${stageGuards([item.absPath])} && ${script}`),
              perFileLimit,
            );
            assembling = true;
            await guardedSend(
              `${setup} && test ! -L ${pdir} && ${assemble} > ${dest} && ${gzipped ? `gzip -dc ${dest} > ${temp} && rm -f ${dest} && ` : ""}${commit} && rm -rf ${pdir}`,
            );
          } catch (error) {
            const wipe = assembling ? `rm -rf ${pdir} && ` : "";
            await guardedSend(
              `${wipe}${gzipped ? `rm -f ${temp} ${dest}` : `rm -f ${temp}`}`,
              AbortSignal.timeout(CLEANUP_TIMEOUT_MS),
            ).catch(() => undefined);
            throw error;
          }
        };

        if (!shouldPack) {
          const limit = unique ? Math.min(4, pending.length) : 1;
          await transferBatch(pending, limit, (item) => stageChunkedFile(encode(item), Math.floor(transferLimit / limit)));
          recordHostMeta();
          return;
        }

        const deduped = new Map<string, PreparedFile>();
        for (const item of pending) {
          deduped.delete(item.absPath);
          deduped.set(item.absPath, item);
        }
        const small: EncodedEntry[] = [];
        const large: EncodedEntry[] = [];
        for (const item of deduped.values()) {
          const encoded = encode(item);
          if (encoded.data && encoded.dataLen <= (BUNDLE_SINGLE_FILE_MAX_B64 * 3) / 4) small.push(encoded);
          else large.push(encoded);
        }

        const clearPart = clearPaths.length ? ` && rm -rf -- ${clearPaths.map(shellQuote).join(" ")}` : "";

        const buildBatchScript = (
          batch: readonly EncodedEntry[],
          includeClear: boolean,
        ): { readonly script: string; readonly cleanup: string } => {
          const guards = stageGuards([...(includeClear ? preparePaths : []), ...batch.map((item) => item.absPath)]);
          const extraDirs = includeClear ? ensurePaths : [];
          const dirs = [...new Set([...extraDirs, ...batch.map((item) => item.dirPath)])].map(shellQuote).join(" ");
          const steps = batch.map(writeInline).join(" && ");
          const script = `${guards} && ${ENSURE_WORKSPACE_SH}${includeClear ? clearPart : ""} && mkdir -p ${dirs} && umask 077 && set -C && ${steps}`;
          return { script, cleanup: `${guards} && rm -f ${batch.map((item) => item.temp).join(" ")}` };
        };

        if (small.length === 0 && preparePaths.length > 0) {
          const extraMkdir = ensurePaths.length > 0 ? ` && mkdir -p ${ensurePaths.map(shellQuote).join(" ")}` : "";
          await send(`${stageGuards(preparePaths)} && ${ENSURE_WORKSPACE_SH}${clearPart}${extraMkdir}`);
        } else if (small.length > 0) {
          const maxBatchBytes = Math.max(STAGE_BASE64_CHUNK_BYTES, BUNDLE_SINGLE_FILE_MAX_B64 + 2_048);
          const batches: EncodedEntry[][] = [];
          let current: EncodedEntry[] = [];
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

          const runBatch = async (batch: readonly EncodedEntry[], includeClear: boolean): Promise<void> => {
            const { script, cleanup } = buildBatchScript(batch, includeClear);
            try {
              await send(script);
            } catch (error) {
              await send(cleanup).catch(() => undefined);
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
          await transferBatch(large, limit, (item) => stageChunkedFile(item, Math.floor(transferLimit / limit)));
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
      knownCids?: readonly WorkspaceCidFileEntry[],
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
          const changed = await execute(`egress ${entry.vmName} integrations`, cfg.token, guard.signal);
          if (changed.status >= 400 || changed.exitCode !== 0) throw startFailure("restrict", changed);
        }
        await ensureResumed(entry, cfg.token, guard.signal);
        const push = transfer?.mode === "push" && entry.egress === "all" && allowNet !== false ? transfer : undefined;
        if (!push && hasSshTransport()) {
          const remote = openRootRemoteEnv(entry.vmName, entry.sessionId);
          const exportPath = `/tmp/pol-export-${randomUUID()}.tar.zst`;
          const knownPath = knownCids?.length ? `/tmp/pol-export-${randomUUID()}.known.json` : undefined;
          let connected = true;
          try {
            let sshReady = true;
            if (knownPath && knownCids?.length) {
              const payload = JSON.stringify(knownCids.map(({ path, cid, sha256, size }) => ({ path, cid, sha256, size })));
              const wroteKnown = await remote.writeFile(knownPath, payload, withAbortSignal(guard.signal, BACKGROUND_CONTEXT));
              if (!wroteKnown.ok) {
                if (isLostRemoteError(wroteKnown.error)) {
                  connected = false;
                  sshReady = false;
                  await fallBackFromSsh(entry.vmName, wroteKnown.error);
                } else {
                  throw wroteKnown.error;
                }
              }
            }
            if (sshReady) {
              const knownEnv = knownPath ? `export POL_EXPORT_KNOWN_CIDS=${shellQuote(knownPath)} && ` : "";
              const packed = await execRemoteSh(
                remote,
                `${knownEnv}umask 077 && ${EXPORT_WORKSPACE_SH} > ${shellQuote(exportPath)}`,
                guard.signal,
                timeoutMs,
              );
              if (!packed.ok && packed.connectionLost) {
                connected = false;
                await fallBackFromSsh(entry.vmName, packed.error);
              } else {
                if (!packed.ok) throw packed.error;
                if (packed.reply.exitCode !== 0) throw startFailure("exportWorkspace", packed.reply);
                const readRes = await remote.readBinaryFile(exportPath, withAbortSignal(guard.signal, BACKGROUND_CONTEXT));
                if (!readRes.ok) throw readRes.error;
                if (!readRes.value.byteLength || readRes.value.byteLength > MAX_WORKSPACE_TRANSFER_BYTES) {
                  throw new Error("Couldn’t read the workspace archive.");
                }
                verifyExportedArchiveCids(readRes.value, knownCids ?? []);
                return readRes.value;
              }
            }
          } finally {
            if (connected) {
              const cleanPaths = knownPath ? `${shellQuote(exportPath)} ${shellQuote(knownPath)}` : shellQuote(exportPath);
              await execRemoteSh(remote, `rm -f ${cleanPaths}`, AbortSignal.timeout(CLEANUP_TIMEOUT_MS), CLEANUP_TIMEOUT_MS).catch(
                () => undefined,
              );
            }
          }
        }
        if (!push && (entry.egress !== "all" || restrict)) {
          const exportPath = `/tmp/pol-export-${randomUUID()}.tar.zst`;
          const packed = await runSshVmChecked(
            entry.vmName,
            cfg.token,
            `umask 077 && ${EXPORT_WORKSPACE_SH} > ${shellQuote(exportPath)}`,
            guard.signal,
            "exportWorkspace",
          ).catch(() => undefined);
          if (packed) {
            const viaBridge = await bridgeGet(entry, cfg, exportPath, guard.signal);
            if (viaBridge) {
              verifyExportedArchiveCids(viaBridge, knownCids ?? []);
              return viaBridge;
            }
            await execute(`rm -f ${shellQuote(exportPath)}`, cfg.token, AbortSignal.timeout(CLEANUP_TIMEOUT_MS), entry.vmName).catch(
              () => undefined,
            );
          }
        }
        const cmd = push ? buildVmTransferCommand(push) : EXPORT_WORKSPACE_SH;
        const result = await runSshVmChecked(entry.vmName, cfg.token, cmd, guard.signal, "exportWorkspace");
        const archive = push ? push.takeArchive?.() : result.stdoutBytes;
        if (!archive?.byteLength || archive.byteLength > MAX_WORKSPACE_TRANSFER_BYTES)
          throw new Error("Couldn’t read the workspace archive.");
        if (!push) verifyExportedArchiveCids(archive, knownCids ?? []);
        return archive;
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
      merge = false,
      transferTimeoutMs = timeoutMs,
      cidTransfer?: SandboxDirectCidTransfer,
    ): Promise<void> {
      const key = sessionId.trim();
      if (!key) throw new Error("importWorkspace requires a non-empty sessionId");
      if (archive.byteLength === 0) throw new Error("importWorkspace requires a non-empty .tar.zst archive");
      const cleanSubdir = sanitizeTransferSubdir(targetSubdir);
      const effectiveAllowNet = allowNet === false || sessions.get(key)?.egress === "none" ? false : allowNet;
      const cfg = readVmConfig(effectiveAllowNet);
      const entry = await acquireSession(key, cfg, timeoutMs, signal);
      const guard = combineSignals(transferTimeoutMs, signal);
      const send = (body: string) => runSshVmChecked(entry.vmName, cfg.token, body, guard.signal, "importWorkspace");
      const scope = { ...(cleanSubdir ? { targetSubdir: cleanSubdir } : {}), merge };
      const file = `pol-ckpt.tar.zst.${randomUUID()}`;
      const archivePath = `/tmp/${file}`;
      let diskArchive = archive;
      let expectedSha256 = sha256HexOf(diskArchive);
      let endpoint: WorkspaceTransfer = { mode: "disk", file, expectedSha256, ...scope };
      const cidEntries = cidTransfer ? extractArchiveCidManifest(archive) : [];
      let local = false;

      const materializeFallback = async (): Promise<void> => {
        if (!cidTransfer || cidEntries.length === 0 || diskArchive !== archive) return;
        diskArchive = await cidTransfer.materializeForDisk(guard.signal);
        expectedSha256 = sha256HexOf(diskArchive);
        endpoint = { mode: "disk", file, expectedSha256, ...scope };
      };

      const probeVmCidFiles = async (
        remote: RemoteExecutionEnv,
        prepared: readonly { readonly entry: WorkspaceCidFileEntry; readonly absPath: string }[],
      ): Promise<
        | { readonly ok: true; readonly matched: Set<number>; readonly conflicted: Set<number> }
        | { readonly ok: false; readonly error: Error; readonly connectionLost: boolean }
      > => {
        const header = [
          "if command -v sha256sum >/dev/null 2>&1; then __h=sha256sum; else __h='shasum -a 256'; fi",
          `__c() { i=$1; p=$2; e=$3; d=\${p%/*}; cur=${WORKSPACE_ROOT}; rem=\${d#${WORKSPACE_ROOT}}; rem=\${rem#/}; if [ -L "$cur" ]; then echo "C $i"; return; fi; while [ -n "$rem" ]; do seg=\${rem%%/*}; cur="$cur/$seg"; if [ -L "$cur" ] || { [ -e "$cur" ] && [ ! -d "$cur" ]; }; then echo "C $i"; return; fi; [ "$seg" = "$rem" ] && break; rem=\${rem#*/}; done; if [ -L "$p" ]; then echo "C $i"; return; fi; if [ -f "$p" ]; then s=$($__h < "$p" 2>/dev/null); s=\${s%% *}; if [ "$s" = "$e" ]; then echo "M $i"; else echo "C $i"; fi; return; fi; if [ -e "$p" ]; then echo "C $i"; fi; }`,
        ].join("\n");
        const matched = new Set<number>();
        const conflicted = new Set<number>();
        const flush = async (lines: readonly string[]) => {
          if (lines.length === 0) return { ok: true as const };
          const res = await execRemoteSh(remote, `${header}\n${lines.join("\n")}`, guard.signal, transferTimeoutMs);
          if (!res.ok) return res;
          if (res.reply.exitCode !== 0)
            return { ok: false as const, error: startFailure("importWorkspace", res.reply), connectionLost: false };
          for (const line of res.reply.stdout.split("\n")) {
            const m = /^([MC]) (\d+)$/.exec(line.trim());
            if (!m?.[1] || !m[2]) continue;
            const idx = Number.parseInt(m[2], 10);
            if (m[1] === "M") matched.add(idx);
            else conflicted.add(idx);
          }
          return { ok: true as const };
        };
        let batch: string[] = [];
        let batchBytes = Buffer.byteLength(header, "utf8");
        for (let i = 0; i < prepared.length; i++) {
          const item = prepared[i];
          if (!item) continue;
          const line = `__c ${i} ${shellQuote(item.absPath)} ${shellQuote(item.entry.sha256)}`;
          const lineBytes = Buffer.byteLength(line, "utf8") + 1;
          if (batch.length > 0 && batchBytes + lineBytes > 60_000) {
            const r = await flush(batch);
            if (!r.ok) return r;
            batch = [];
            batchBytes = Buffer.byteLength(header, "utf8");
          }
          batch.push(line);
          batchBytes += lineBytes;
        }
        const tail = await flush(batch);
        if (!tail.ok) return tail;
        return { ok: true, matched, conflicted };
      };

      const buildCommandBatches = <T>(
        items: readonly T[],
        buildCmd: (batch: readonly T[]) => string,
        maxItems = 40,
        maxBytes = 60_000,
      ): string[] => {
        const cmds: string[] = [];
        let batch: T[] = [];
        for (const item of items) {
          const candidate = [...batch, item];
          const candidateCmd = buildCmd(candidate);
          if (batch.length > 0 && (candidate.length > maxItems || Buffer.byteLength(candidateCmd, "utf8") > maxBytes)) {
            cmds.push(buildCmd(batch));
            batch = [item];
          } else {
            batch = candidate;
          }
        }
        if (batch.length > 0) cmds.push(buildCmd(batch));
        return cmds;
      };

      class SshConnectionLostError extends Error {
        override readonly cause: Error;
        constructor(cause: Error) {
          super(cause.message);
          this.cause = cause;
        }
      }

      try {
        if (transfer?.mode === "pull" && entry.egress === "all" && effectiveAllowNet !== false) {
          await send(`${ENSURE_WORKSPACE_SH} && ${buildVmTransferCommand({ ...transfer, ...scope })}`);
          entry.hostMetaDigests.clear();
          return;
        }
        local = true;
        if (hasSshTransport()) {
          const remote = openRootRemoteEnv(entry.vmName, entry.sessionId);
          const ctx = withAbortSignal(guard.signal, BACKGROUND_CONTEXT);
          let useDirectCid = Boolean(cidTransfer && cidEntries.length > 0);
          let preProbeMatched: Set<number> | undefined;
          const targetRoot = cleanSubdir ? `${WORKSPACE_ROOT}/${cleanSubdir}` : WORKSPACE_ROOT;
          const preparedCids = useDirectCid
            ? cidEntries.map((cidEntry) => {
                const relPath = normalizeWorkspaceRelPath(cidEntry.path, posix);
                const absPath = posix.join(targetRoot, relPath);
                if (!absPath.startsWith(`${targetRoot}/`)) throw new Error(`workspace path "${cidEntry.path}" escapes /workspace`);
                return { entry: cidEntry, relPath, absPath, dirPath: posix.dirname(absPath) };
              })
            : [];

          if (useDirectCid && cidTransfer?.verifyBlob) {
            for (const item of preparedCids) {
              if (!cidTransfer.verifyBlob(item.entry)) {
                throw new Error(`workspace blob not found for ${item.relPath}`);
              }
            }
          }

          let archiveTouched = false;
          let stagedPaths: string[] = [];
          const runHttpCleanup = async (paths: readonly string[]) => {
            for (const cmd of buildCommandBatches(paths, (batch) => `rm -f ${batch.map(shellQuote).join(" ")}`)) {
              await execute(cmd, cfg.token, AbortSignal.timeout(CLEANUP_TIMEOUT_MS), entry.vmName).catch(() => undefined);
            }
          };
          const runSshOrHttpCleanup = async (paths: readonly string[]) => {
            let sshAlive = true;
            for (const cmd of buildCommandBatches(paths, (batch) => `rm -f ${batch.map(shellQuote).join(" ")}`)) {
              if (sshAlive) {
                const res = await execRemoteSh(remote, cmd, AbortSignal.timeout(CLEANUP_TIMEOUT_MS), CLEANUP_TIMEOUT_MS).catch(
                  () => undefined,
                );
                if (res?.ok) continue;
                sshAlive = false;
              }
              await execute(cmd, cfg.token, AbortSignal.timeout(CLEANUP_TIMEOUT_MS), entry.vmName).catch(() => undefined);
            }
          };

          try {
            if (useDirectCid && merge) {
              const probed = await probeVmCidFiles(remote, preparedCids);
              if (!probed.ok) {
                if (probed.connectionLost) throw new SshConnectionLostError(probed.error);
                throw probed.error;
              }
              if (probed.conflicted.size > 0) {
                await materializeFallback();
                useDirectCid = false;
              } else {
                preProbeMatched = probed.matched;
              }
            }

            archiveTouched = true;
            const init = await execRemoteSh(
              remote,
              `umask 077 && set -C && : > ${shellQuote(archivePath)}`,
              guard.signal,
              transferTimeoutMs,
            );
            if (!init.ok) {
              if (init.connectionLost) throw new SshConnectionLostError(init.error);
              throw init.error;
            }
            if (init.reply.exitCode !== 0) throw startFailure("importWorkspace", init.reply);

            const wrote = await remote.writeFile(archivePath, diskArchive, ctx);
            if (!wrote.ok) {
              if (!guard.signal.aborted && isLostRemoteError(wrote.error)) throw new SshConnectionLostError(wrote.error);
              throw wrote.error;
            }

            const applyEndpoint: WorkspaceTransfer = useDirectCid ? { ...endpoint, skipCidHydrate: true } : endpoint;
            const applied = await execRemoteSh(
              remote,
              `${ENSURE_WORKSPACE_SH} && ${buildVmTransferCommand(applyEndpoint)}`,
              guard.signal,
              transferTimeoutMs,
            );
            if (!applied.ok) {
              if (applied.connectionLost) throw new SshConnectionLostError(applied.error);
              throw applied.error;
            }
            if (applied.reply.exitCode !== 0) throw startFailure("importWorkspace", applied.reply);
            archiveTouched = false;

            if (useDirectCid && cidTransfer) {
              let matched = preProbeMatched;
              if (!matched) {
                const probed = await probeVmCidFiles(remote, preparedCids);
                if (!probed.ok) {
                  if (probed.connectionLost) throw new SshConnectionLostError(probed.error);
                  throw probed.error;
                }
                matched = probed.matched;
              }
              const missing = preparedCids
                .filter((_, index) => !matched.has(index))
                .map((item) => {
                  const stage = `${item.dirPath}/.pol-stage-${randomUUID()}`;
                  return { ...item, stage, qStage: shellQuote(stage), qDest: shellQuote(item.absPath) };
                });
              if (missing.length > 0) {
                const dirs = [...new Set(missing.map((item) => item.dirPath))];
                const prepCmds = buildCommandBatches(
                  dirs,
                  (batch) => `${stageGuards(batch)} && mkdir -p ${batch.map(shellQuote).join(" ")}`,
                );
                for (const cmd of prepCmds) {
                  const prep = await execRemoteSh(remote, cmd, guard.signal, transferTimeoutMs);
                  if (!prep.ok) {
                    if (prep.connectionLost) throw new SshConnectionLostError(prep.error);
                    throw prep.error;
                  }
                  if (prep.reply.exitCode !== 0) throw startFailure("importWorkspace", prep.reply);
                }

                stagedPaths = missing.map((item) => item.stage);
                try {
                  await transferBatch(missing, Math.min(6, missing.length), async (item) => {
                    const bytes = cidTransfer.readBlob(item.entry);
                    if (!bytes) throw new Error(`workspace blob not found for ${item.relPath}`);
                    if (bytes.byteLength !== item.entry.size || sha256HexOf(bytes) !== item.entry.sha256) {
                      throw new Error(`workspace blob integrity check failed for ${item.relPath}`);
                    }
                    const wroteBlob = await remote.writeFile(item.stage, bytes, ctx);
                    if (!wroteBlob.ok) {
                      if (!guard.signal.aborted && isLostRemoteError(wroteBlob.error)) {
                        throw new SshConnectionLostError(wroteBlob.error);
                      }
                      throw wroteBlob.error;
                    }
                    const modeOctal = (item.entry.mode & 0o777 || 0o644).toString(8);
                    const targetGuard = merge
                      ? `test ! -e ${item.qDest} && test ! -L ${item.qDest}`
                      : `test ! -d ${item.qDest} && (test ! -L ${item.qDest} || rm -f ${item.qDest})`;
                    const commit = await execRemoteSh(
                      remote,
                      `${stageGuards([item.dirPath, item.stage])} && ${targetGuard} && ${verifyBytes(item.stage, item.entry.sha256)} && chmod ${modeOctal} ${item.qStage} && mv -f ${item.qStage} ${item.qDest}`,
                      guard.signal,
                      transferTimeoutMs,
                    );
                    if (!commit.ok) {
                      if (commit.connectionLost) throw new SshConnectionLostError(commit.error);
                      throw commit.error;
                    }
                    if (commit.reply.exitCode !== 0) throw startFailure("importWorkspace", commit.reply);
                  });
                } catch (err) {
                  if (!(err instanceof SshConnectionLostError) && (guard.signal.aborted || !isLostRemoteError(err))) {
                    await runSshOrHttpCleanup(stagedPaths);
                  }
                  throw err;
                }
              }
            }
            entry.hostMetaDigests.clear();
            return;
          } catch (err) {
            const lostErr =
              err instanceof SshConnectionLostError
                ? err.cause
                : !guard.signal.aborted && isLostRemoteError(err)
                  ? err instanceof Error
                    ? err
                    : new Error(String(err))
                  : undefined;
            if (!lostErr) throw err;
            await fallBackFromSsh(entry.vmName, lostErr);
            const cleanupPaths = [...(archiveTouched ? [archivePath] : []), ...stagedPaths];
            if (cleanupPaths.length > 0) await runHttpCleanup(cleanupPaths);
          }
        }
        await materializeFallback();
        let uploadedByBridge = false;
        if (diskArchive.byteLength >= BRIDGE_MIN_BYTES) {
          await send(`umask 077 && set -C && : > ${archivePath}`);
          uploadedByBridge = await bridgePut(entry, cfg, archivePath, diskArchive, expectedSha256, guard.signal);
          if (!uploadedByBridge) await send(`rm -f ${archivePath}`).catch(() => undefined);
        }
        let finish = "";
        if (!uploadedByBridge) {
          const partDir = `/tmp/.pol-ckpt-${expectedSha256.slice(0, 32)}`;
          const pdir = shellQuote(partDir);
          const target = shellQuote(archivePath);
          const assemble = await uploadParts(partDir, diskArchive, send, send, transferLimit);
          await send(
            `test ! -L ${pdir} && umask 077 && set -C && ${assemble} > ${target} && { ${verifyBytes(archivePath, expectedSha256)} || { rm -rf ${pdir} ${target}; exit 3; }; }`,
          );
          finish = ` && rm -rf ${pdir}`;
        }
        await send(`${ENSURE_WORKSPACE_SH} && ${buildVmTransferCommand(endpoint)}${finish}`);
        entry.hostMetaDigests.clear();
      } catch (err) {
        if (local) {
          await execute(`rm -f ${archivePath}`, cfg.token, AbortSignal.timeout(CLEANUP_TIMEOUT_MS), entry.vmName).catch(() => undefined);
        }
        throw err;
      } finally {
        guard.cleanup();
        endUse(entry);
      }
    },

    warmStandby(): Promise<void> {
      return replenishStandby();
    },

    vmNameOf(sessionId: string): string | undefined {
      const entry = sessions.get(sessionId.trim());
      return entry && !entry.closed ? entry.vmName : undefined;
    },

    canReachHost(sessionId: string, allowNet?: boolean): boolean {
      if (allowNet === false || (readLive(opts.egress) ?? "none") !== "all") return false;
      const entry = sessions.get(sessionId.trim());
      return !entry || entry.closed || entry.egress === "all";
    },

    supportsDirectCidTransfer(): boolean {
      return hasSshTransport();
    },

    ...(hasSshTransport() ? { openExecutionEnv, openOfflineEnv: openExecutionEnv } : {}),

    async closeSession(sessionId: string): Promise<void> {
      const key = sessionId.trim();
      if (!key) return;
      const pending = booting.get(key);
      if (pending) pending.closing = true;
      const existing = sessions.get(key);
      if (existing) await destroyEntry(existing);
      await pending?.ready.catch(() => undefined);
      const pendingClose = closingBySession.get(key);
      if (pendingClose) {
        await pendingClose;
      }
    },

    async dispose(): Promise<void> {
      disposed = true;
      disposeController.abort(new Error("exe.dev sandbox backend has been disposed"));
      clearInterval(heartbeat);
      const entries = [...sessions.values()];
      const idleStandby = standby.splice(0, standby.length);
      const openSshVmNames = [...sshDaemonConnections.keys()];
      await Promise.allSettled([
        reaping,
        ...entries.map((entry) => destroyEntry(entry)),
        ...openSshVmNames.map((vmName) => closeSshDaemonConnection(vmName)),
        ...idleStandby.map((item) => removeVm(item.vmName, item.token)),
        ...[...warmingTasks],
        ...Array.from(booting.values(), (boot) => boot.ready),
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
