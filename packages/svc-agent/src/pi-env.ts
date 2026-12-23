import { randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { posix, resolve } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import {
  type BinaryReader,
  type DirReader,
  type ExecutionEnv,
  ExecutionError,
  err,
  type FileChange,
  FileError,
  type FileErrorCode,
  type FileInfo,
  type FileWatcher,
  LineScanner,
  ok,
  type Result,
  type ShellExecOptions,
  type ShellExecResult,
  type TextLineReader,
  type WatchTarget,
} from "@earendil-works/pi-durable/env";
import { type Connection, RemoteExecutionEnv } from "@earendil-works/pi-env";
import { type ComputerMode, resolveBotWorkspaceCwd, resolveBotWorkspacePath, shellQuote, WorkspacePathError } from "rakazo-computer";
import type { SandboxBackend } from "./sandbox.ts";
import { MAX_WORKSPACE_TRANSFER_BYTES } from "./workspace-transfer.ts";

export const WORKSPACE_ROOT = "/workspace";
export const DEFAULT_SANDBOX_COMMAND_TIMEOUT_MS = 300_000;
export const MAX_SANDBOX_COMMAND_TIMEOUT_SEC = 3_600;
export const SANDBOX_ACTIVITY_HEARTBEAT_MS = 30_000;

export interface TeamWorkspaceScope {
  readonly scope: ComputerMode;
  readonly botId: string;
}

export interface SandboxExecutionEnvOptions {
  readonly sandbox: SandboxBackend;
  readonly signal?: AbortSignal;
  readonly sessionId: string;
  readonly cwd?: string;
  readonly teamScope?: TeamWorkspaceScope;
  readonly defaultTimeoutMs?: number | (() => number);
  readonly maxOutputBytes?: number;
  readonly allowNet?: () => boolean;
  readonly shellEnv?: Readonly<Record<string, string>>;
  readonly onActivity?: () => void;
}

export interface PiDaemonExecutionEnvOptions {
  readonly connection: Connection;
  readonly sessionId: string;
  readonly realWorkspaceRoot: string;
  readonly local?: boolean;
  readonly cwd?: string;
  readonly teamScope?: TeamWorkspaceScope;
  readonly defaultTimeoutMs?: number | (() => number);
  readonly shellEnv?: Readonly<Record<string, string>>;
  readonly closeConnectionOnCleanup?: boolean;
  readonly onActivity?: () => void;
}

interface NormalizedWorkspaceTarget {
  readonly virtualPath: string;
  readonly relPath: string;
}

function readTimeoutMs(raw: number | (() => number) | undefined): number {
  const val = typeof raw === "function" ? raw() : raw;
  if (typeof val !== "number" || !Number.isFinite(val) || val < 1_000) {
    return DEFAULT_SANDBOX_COMMAND_TIMEOUT_MS;
  }
  return Math.min(MAX_SANDBOX_COMMAND_TIMEOUT_SEC * 1_000, Math.trunc(val));
}

async function withActivityHeartbeat<T>(onActivity: (() => void) | undefined, work: () => Promise<T>): Promise<T> {
  if (!onActivity) return work();
  try {
    onActivity();
  } catch {
    undefined;
  }
  const timer = setInterval(() => {
    try {
      onActivity();
    } catch {
      undefined;
    }
  }, SANDBOX_ACTIVITY_HEARTBEAT_MS);
  timer.unref?.();
  try {
    return await work();
  } finally {
    clearInterval(timer);
  }
}

function defaultTeamCwd(teamScope: TeamWorkspaceScope | undefined): string {
  if (teamScope?.scope !== "team") return WORKSPACE_ROOT;
  const rel = resolveBotWorkspaceCwd("team", teamScope.botId, undefined);
  return rel ? posix.join(WORKSPACE_ROOT, rel) : WORKSPACE_ROOT;
}

function initialEnvCwd(cwd: string | undefined, teamScope: TeamWorkspaceScope | undefined): string {
  const base = defaultTeamCwd(teamScope);
  if (!cwd) return base;
  const norm = normalizeWorkspacePath(base, cwd, teamScope);
  return norm.ok ? norm.value.virtualPath : base;
}

function relFromVirtual(virtualPath: string): string {
  return virtualPath === WORKSPACE_ROOT ? "." : virtualPath.slice(WORKSPACE_ROOT.length + 1);
}

function normalizeWorkspacePath(
  cwd: string,
  rawPath: string,
  teamScope?: TeamWorkspaceScope,
): Result<NormalizedWorkspaceTarget, FileError> {
  if (!rawPath || rawPath.includes("\u0000")) {
    return err(new FileError("invalid", "Path must be a non-empty string without null bytes", rawPath));
  }
  const base = cwd.startsWith(WORKSPACE_ROOT) ? cwd : defaultTeamCwd(teamScope);
  let candidate = rawPath.trim();
  if (candidate === "~") candidate = WORKSPACE_ROOT;
  else if (candidate.startsWith("~/")) candidate = posix.join(WORKSPACE_ROOT, candidate.slice(2));
  if (
    teamScope?.scope === "team" &&
    !candidate.startsWith("/") &&
    (candidate === "shared" || candidate.startsWith("shared/") || candidate === "bots" || candidate.startsWith("bots/"))
  ) {
    try {
      const rel = resolveBotWorkspacePath("team", teamScope.botId, candidate);
      candidate = posix.join(WORKSPACE_ROOT, rel);
    } catch (caught) {
      if (caught instanceof WorkspacePathError) {
        return err(new FileError("permission_denied", caught.message, rawPath));
      }
      throw caught;
    }
  }
  const resolved = candidate.startsWith("/") ? posix.normalize(candidate) : posix.resolve(base, candidate);
  if (resolved !== WORKSPACE_ROOT && !resolved.startsWith(`${WORKSPACE_ROOT}/`)) {
    return err(new FileError("permission_denied", `Path escapes ${WORKSPACE_ROOT}: ${rawPath}`, rawPath));
  }
  return ok({ virtualPath: resolved, relPath: relFromVirtual(resolved) });
}

function joinWorkspaceParts(
  currentCwd: string,
  parts: readonly string[],
  teamScope: TeamWorkspaceScope | undefined,
  context: Context,
): Result<string, FileError> {
  if (context.abortSignal?.aborted) return err(new FileError("aborted", "Operation aborted"));
  if (parts.length === 0) return ok(currentCwd);
  const joined = parts[0]?.startsWith("/") ? posix.join(...parts) : posix.resolve(currentCwd, posix.join(...parts));
  const norm = normalizeWorkspacePath(currentCwd, joined, teamScope);
  return norm.ok ? ok(norm.value.virtualPath) : err(new FileError("permission_denied", `Joined path escapes ${WORKSPACE_ROOT}`));
}

function resolveExecTarget(
  currentCwd: string,
  command: string | readonly string[],
  execOpts: ShellExecOptions | undefined,
  defaultTimeoutMs: number | (() => number) | undefined,
  teamScope: TeamWorkspaceScope | undefined,
  context: Context,
): Result<{ readonly cwd: NormalizedWorkspaceTarget; readonly timeoutSec: number }, ExecutionError> {
  if (context.abortSignal?.aborted) return err(new ExecutionError("aborted", "Command aborted"));
  if (Array.isArray(command) && command.length === 0) return err(new ExecutionError("spawn_error", "Empty command array"));
  const cwdNorm = execOpts?.cwd
    ? normalizeWorkspacePath(currentCwd, execOpts.cwd, teamScope)
    : ok({ virtualPath: currentCwd, relPath: relFromVirtual(currentCwd) });
  if (!cwdNorm.ok) {
    const cause = cwdNorm.error instanceof Error ? cwdNorm.error : new Error(String(cwdNorm.error));
    return err(new ExecutionError("spawn_error", cause.message, cause));
  }
  if (execOpts?.timeout !== undefined) {
    if (!Number.isFinite(execOpts.timeout) || execOpts.timeout <= 0) {
      return err(new ExecutionError("timeout", "Invalid timeout: must be a positive number of seconds"));
    }
    return ok({ cwd: cwdNorm.value, timeoutSec: Math.min(MAX_SANDBOX_COMMAND_TIMEOUT_SEC, execOpts.timeout) });
  }
  return ok({
    cwd: cwdNorm.value,
    timeoutSec: Math.min(MAX_SANDBOX_COMMAND_TIMEOUT_SEC, Math.max(1, Math.round(readTimeoutMs(defaultTimeoutMs) / 1_000))),
  });
}

function normalizePosixRoot(root: string, local: boolean): string {
  const clean = local ? resolve(existsSync(root) ? realpathSync(root) : root) : posix.normalize(root);
  return clean.length > 1 ? clean.replace(/\/+$/, "") : clean;
}

export function createPiDaemonExecutionEnv(options: PiDaemonExecutionEnvOptions): ExecutionEnv {
  const local = options.local === true;
  const realRoot = normalizePosixRoot(options.realWorkspaceRoot, local);
  let currentCwd = initialEnvCwd(options.cwd, options.teamScope);

  const toReal = (relPath: string): string => (relPath === "." ? realRoot : `${realRoot}/${relPath}`);
  const toVirtual = (realPath: string): string | undefined => {
    const clean = realPath.length > 1 ? realPath.replace(/\/+$/, "") : realPath;
    if (clean === realRoot) return WORKSPACE_ROOT;
    return clean.startsWith(`${realRoot}/`) ? `${WORKSPACE_ROOT}/${clean.slice(realRoot.length + 1)}` : undefined;
  };
  const mapInfo = (info: FileInfo): FileInfo => {
    const v = toVirtual(info.path) ?? `${WORKSPACE_ROOT}/${info.name}`;
    return { ...info, name: posix.basename(v), path: v };
  };

  const remote = new RemoteExecutionEnv({
    connection: options.connection,
    id: `pi-env:${options.sessionId}`,
    cwd: toReal(relFromVirtual(currentCwd)),
    ...(options.shellEnv ? { shellEnv: { ...options.shellEnv } } : {}),
  });

  const checkCanonicalInside = async (realPath: string, virtualPath: string, context: Context): Promise<Result<string, FileError>> => {
    const canon = await remote.canonicalPath(realPath, context);
    if (!canon.ok) return canon;
    const mapped = toVirtual(canon.value);
    return mapped && normalizeWorkspacePath(currentCwd, mapped, options.teamScope).ok
      ? ok(mapped)
      : err(new FileError("permission_denied", "Symlink target escapes workspace", virtualPath));
  };

  const withReal = async <T>(
    rawPath: string,
    fn: (real: string, norm: NormalizedWorkspaceTarget) => Promise<Result<T, FileError>>,
  ): Promise<Result<T, FileError>> => {
    const norm = normalizeWorkspacePath(currentCwd, rawPath, options.teamScope);
    return norm.ok ? fn(toReal(norm.value.relPath), norm.value) : norm;
  };

  const withChecked = <T>(
    rawPath: string,
    context: Context,
    fn: (real: string, norm: NormalizedWorkspaceTarget) => Promise<Result<T, FileError>>,
  ): Promise<Result<T, FileError>> =>
    withReal(rawPath, async (real, norm) => {
      const checked = await checkCanonicalInside(real, norm.virtualPath, context);
      return checked.ok ? fn(real, norm) : checked;
    });

  const ensureTmpRoot = async (context: Context): Promise<Result<string, FileError>> => {
    const tmpRoot = toReal(".pol-tmp");
    const mkRes = await remote.createDir(tmpRoot, { recursive: true }, context);
    return mkRes.ok ? ok(tmpRoot) : mkRes;
  };

  return {
    id: `pi-env:${options.sessionId}`,
    get cwd() {
      return currentCwd;
    },
    set cwd(next: string) {
      const norm = normalizeWorkspacePath(currentCwd, next, options.teamScope);
      if (norm.ok) {
        currentCwd = norm.value.virtualPath;
        remote.cwd = toReal(norm.value.relPath);
      }
    },

    async absolutePath(rawPath: string, context: Context): Promise<Result<string, FileError>> {
      if (context.abortSignal?.aborted) return err(new FileError("aborted", "Operation aborted", rawPath));
      const norm = normalizeWorkspacePath(currentCwd, rawPath, options.teamScope);
      return norm.ok ? ok(norm.value.virtualPath) : norm;
    },

    async joinPath(parts: string[], context: Context): Promise<Result<string, FileError>> {
      return joinWorkspaceParts(currentCwd, parts, options.teamScope, context);
    },

    readTextFile: (rawPath, context) => withChecked(rawPath, context, (real) => remote.readTextFile(real, context)),
    readBinaryFile: (rawPath, context) => withChecked(rawPath, context, (real) => remote.readBinaryFile(real, context)),
    openTextLineReader: (rawPath, context) => withChecked(rawPath, context, (real) => remote.openTextLineReader(real, context)),
    readTextLines: (rawPath, lineOpts, context) => withChecked(rawPath, context, (real) => remote.readTextLines(real, lineOpts, context)),

    openBinaryReader: (rawPath, readerOpts, context) =>
      withReal(rawPath, async (real, norm) => {
        if (!readerOpts?.noFollow) {
          const checked = await checkCanonicalInside(real, norm.virtualPath, context);
          if (!checked.ok) return checked;
        }
        const opened = await remote.openBinaryReader(real, readerOpts, context);
        if (!opened.ok) return opened;
        const reader = opened.value;
        return ok({
          async info(ctx: Context) {
            const infoRes = await reader.info(ctx);
            return infoRes.ok ? ok(mapInfo(infoRes.value)) : infoRes;
          },
          read: (offset, length, ctx) => reader.read(offset, length, ctx),
          scanLines: (scanOpts, ctx) => reader.scanLines(scanOpts, ctx),
          close: (ctx) => reader.close(ctx),
        });
      }),

    writeFile: (rawPath, content, context) =>
      withReal(rawPath, async (real, norm) => {
        if (norm.relPath === ".") {
          return err(new FileError("is_directory", "Cannot overwrite workspace root directory", norm.virtualPath));
        }
        const parentNorm = normalizeWorkspacePath(currentCwd, posix.dirname(norm.virtualPath), options.teamScope);
        if (!parentNorm.ok) return parentNorm;
        const parentReal = toReal(parentNorm.value.relPath);
        const mkRes = await remote.createDir(parentReal, { recursive: true }, context);
        if (!mkRes.ok) return mkRes;
        const parentCheck = await checkCanonicalInside(parentReal, parentNorm.value.virtualPath, context);
        if (!parentCheck.ok) return parentCheck;
        return remote.writeFile(real, content, context);
      }),

    appendFile: (rawPath, content, context) =>
      withReal(rawPath, async (real, norm) => {
        if (norm.relPath === ".") {
          return err(new FileError("is_directory", "Cannot append to workspace root directory", norm.virtualPath));
        }
        return remote.appendFile(real, content, context);
      }),

    truncateFile: (rawPath, size, context) => withReal(rawPath, (real) => remote.truncateFile(real, size, context)),
    flushFile: (rawPath, context) => withReal(rawPath, (real) => remote.flushFile(real, context)),
    flushDir: (rawPath, context) => withReal(rawPath, (real) => remote.flushDir(real, context)),

    renameFile: (sourcePath, destinationPath, context) =>
      withReal(sourcePath, (srcReal) =>
        withReal(destinationPath, async (dstReal, dstNorm) => {
          const mkRes = await remote.createDir(toReal(posix.dirname(dstNorm.relPath)), { recursive: true }, context);
          return mkRes.ok ? remote.renameFile(srcReal, dstReal, context) : mkRes;
        }),
      ),

    fileInfo: (rawPath, context) =>
      withReal(rawPath, async (real) => {
        const res = await remote.fileInfo(real, context);
        return res.ok ? ok(mapInfo(res.value)) : res;
      }),

    listDir: (rawPath, context) =>
      withReal(rawPath, async (real) => {
        const res = await remote.listDir(real, context);
        return res.ok ? ok(res.value.map(mapInfo)) : res;
      }),

    listFiles: (rawPath, listOpts, context) => withReal(rawPath, (real) => remote.listFiles(real, listOpts, context)),
    openFileSearch: (rawPath, searchOpts, context) => withReal(rawPath, (real) => remote.openFileSearch(real, searchOpts, context)),

    openDirReader: (rawPath, context) =>
      withReal(rawPath, async (real) => {
        const opened = await remote.openDirReader(real, context);
        if (!opened.ok) return opened;
        const reader = opened.value;
        return ok({
          async next(maxEntries: number, ctx: Context) {
            const step = await reader.next(maxEntries, ctx);
            return step.ok ? ok({ entries: step.value.entries.map(mapInfo), done: step.value.done }) : step;
          },
          close: (ctx) => reader.close(ctx),
        });
      }),

    canonicalPath: (rawPath, context) => withReal(rawPath, (real, norm) => checkCanonicalInside(real, norm.virtualPath, context)),
    exists: (rawPath, context) => withReal(rawPath, (real) => remote.exists(real, context)),
    createDir: (rawPath, dirOpts, context) => withReal(rawPath, (real) => remote.createDir(real, dirOpts, context)),

    remove: (rawPath, rmOpts, context) =>
      withReal(rawPath, async (real, norm) =>
        norm.relPath === "."
          ? err(new FileError("permission_denied", "Cannot remove workspace root directory", norm.virtualPath))
          : remote.remove(real, rmOpts, context),
      ),

    async createTempDir(prefix: string | undefined, context: Context): Promise<Result<string, FileError>> {
      const tmpRoot = await ensureTmpRoot(context);
      if (!tmpRoot.ok) return tmpRoot;
      const sub = `${tmpRoot.value}/${prefix ?? "tmp-"}${randomUUID().slice(0, 8)}`;
      const created = await remote.createDir(sub, { recursive: false }, context);
      return created.ok ? ok(toVirtual(sub) ?? `${WORKSPACE_ROOT}/.pol-tmp`) : created;
    },

    async createTempFile(fileOpts: { prefix?: string; suffix?: string } | undefined, context: Context): Promise<Result<string, FileError>> {
      const tmpRoot = await ensureTmpRoot(context);
      if (!tmpRoot.ok) return tmpRoot;
      const file = `${tmpRoot.value}/${fileOpts?.prefix ?? "tmp-"}${randomUUID().slice(0, 8)}${fileOpts?.suffix ?? ""}`;
      const wrote = await remote.writeFile(file, new Uint8Array(0), context);
      return wrote.ok ? ok(toVirtual(file) ?? `${WORKSPACE_ROOT}/.pol-tmp`) : wrote;
    },

    async watch(
      targets: readonly WatchTarget[],
      onChange: (change: FileChange) => void,
      context: Context,
    ): Promise<Result<FileWatcher, FileError>> {
      const mappedTargets: WatchTarget[] = [];
      for (const target of targets) {
        const norm = normalizeWorkspacePath(currentCwd, target.path, options.teamScope);
        if (!norm.ok) return norm;
        mappedTargets.push({ ...target, path: toReal(norm.value.relPath) });
      }
      return remote.watch(
        mappedTargets,
        (change) => {
          if (change.kind === "paths") {
            const mappedPaths = change.paths.map((p) => toVirtual(p)).filter((p): p is string => p !== undefined);
            if (mappedPaths.length > 0) onChange({ kind: "paths", paths: mappedPaths });
            return;
          }
          onChange(change);
        },
        context,
      );
    },

    async exec(
      command: string | readonly string[],
      execOpts: ShellExecOptions | undefined,
      context: Context,
    ): Promise<Result<ShellExecResult, ExecutionError>> {
      const target = resolveExecTarget(currentCwd, command, execOpts, options.defaultTimeoutMs, options.teamScope, context);
      if (!target.ok) return target;
      const rewrittenCmd =
        local && realRoot !== WORKSPACE_ROOT && typeof command === "string"
          ? command.replace(/\/workspace(?![A-Za-z0-9_-])/g, realRoot)
          : command;
      const res = await withActivityHeartbeat(options.onActivity, () =>
        remote.exec(rewrittenCmd, { ...execOpts, cwd: toReal(target.value.cwd.relPath), timeout: target.value.timeoutSec }, context),
      );
      if (!res.ok) return res;
      const mappedSpill = res.value.spillPath ? toVirtual(res.value.spillPath) : undefined;
      return mappedSpill ? ok({ ...res.value, spillPath: mappedSpill }) : res;
    },

    async cleanup(context: Context): Promise<void> {
      await remote.cleanup(context);
      if (options.closeConnectionOnCleanup) {
        await options.connection.close();
      }
    },
  };
}

function mapNodeFsCode(code: string | undefined): FileErrorCode {
  switch (code) {
    case "ABORT_ERR":
      return "aborted";
    case "ENOENT":
      return "not_found";
    case "EACCES":
    case "EPERM":
      return "permission_denied";
    case "ENOTDIR":
      return "not_directory";
    case "EISDIR":
      return "is_directory";
    case "EINVAL":
      return "invalid";
    default:
      return "unknown";
  }
}

type RemoteFsReply<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string; readonly message: string };

const REMOTE_FS_SCRIPT = `
import fs from "node:fs";
import path from "node:path";

const wsRaw = path.resolve(process.env.POL_WS || "/workspace");
const ws = fs.existsSync(wsRaw) ? fs.realpathSync(wsRaw) : wsRaw;
const op = process.env.POL_OP || "";
const rel = process.env.POL_REL || ".";
const rel2 = process.env.POL_REL2 || ".";
const arg = process.env.POL_ARG || "";

const fail = (code, msg) => { const e = new Error(msg); e.code = code; throw e; };
const targetOf = (r) => {
  const full = r === "." ? ws : path.resolve(ws, r);
  const root = path.resolve(ws,process.env.POL_ROOT || ".");
  if (full !== root && !full.startsWith(root + path.sep)) fail("EPERM", "Path escapes workspace");
  if (fs.existsSync(full)) {
    const real = fs.realpathSync(full);
    if (real !== root && !real.startsWith(root + path.sep)) fail("EPERM","Symlink target escapes workspace");
  }
  return full;
};
const virtualOf = (full) => (full === ws ? "/workspace" : "/workspace/" + path.relative(ws, full).split(path.sep).join("/"));
const kindOf = (st) => (st.isFile() ? "file" : st.isDirectory() ? "directory" : st.isSymbolicLink() ? "symlink" : null);
const infoOf = (full, st) => {
  const kind = kindOf(st);
  if (!kind) fail("EINVAL", "Unsupported file type");
  const v = virtualOf(full);
  return { name: path.posix.basename(v), path: v, kind, size: Number(st.size), mtimeMs: Number(st.mtimeMs) };
};

try {
  const full = targetOf(rel);
  let value;
  if (op === "exists") value = fs.existsSync(full);
  else if (op === "info") value = infoOf(full, fs.statSync(full));
  else if (op === "canonical") {
    const real = fs.realpathSync(full);
    if (real !== ws && !real.startsWith(ws + path.sep)) fail("EPERM", "Symlink target escapes workspace");
    value = virtualOf(real);
  } else if (op === "read") {
    const st = arg === "nofollow" ? fs.lstatSync(full) : fs.statSync(full);
    if (st.isDirectory()) fail("EISDIR", "Is a directory");
    if (arg === "nofollow" && st.isSymbolicLink()) fail("EINVAL", "Symbolic link not allowed");
    if (!st.isFile()) fail("EINVAL", "Not a regular file");
    const fd = fs.openSync(full, fs.constants.O_RDONLY | (arg === "nofollow" ? fs.constants.O_NOFOLLOW : 0));
    try {
      const current = fs.fstatSync(fd, { bigint: true });
      const version = [current.dev, current.ino, current.size, current.ctimeNs].join("/");
      const offset = Number(process.env.POL_OFFSET || 0);
      if (!current.isFile() || (process.env.POL_VERSION && process.env.POL_VERSION !== version)) fail("EINVAL", "File changed during read");
      const data = Buffer.alloc(Math.min(2 * 1024 * 1024, Number(current.size) - offset));
      const count = fs.readSync(fd, data, 0, data.length, offset);
      if (count !== data.length || fs.fstatSync(fd, { bigint: true }).ctimeNs !== current.ctimeNs) fail("EINVAL", "File changed during read");
      value = { info: infoOf(full, st), version, base64: data.toString("base64") };
    } finally { fs.closeSync(fd); }
  } else if (op === "write" || op === "append") {
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, Buffer.from(arg, "base64"), { flag: op === "append" ? "a" : "w" });
  } else if (op === "truncate") fs.truncateSync(full, Number(arg));
  else if (op === "rename") {
    const dst = targetOf(rel2);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.renameSync(full, dst);
  } else if (op === "listdir") {
    value = [];
    for (const name of fs.readdirSync(full)) {
      const child = path.join(full, name);
      const st = fs.lstatSync(child, { throwIfNoEntry: false });
      if (st && kindOf(st)) value.push(infoOf(child, st));
    }
  } else if (op === "mkdir") fs.mkdirSync(full, { recursive: arg === "recursive" });
  else if (op === "remove") {
    const flags = JSON.parse(arg || "{}");
    fs.rmSync(full, { recursive: Boolean(flags.recursive), force: Boolean(flags.force) });
  } else if (op === "mkdtemp") {
    fs.mkdirSync(full, { recursive: true });
    value = virtualOf(fs.mkdtempSync(path.join(full, arg || "tmp-")));
  } else if (op === "mktemp") {
    const opts = JSON.parse(arg || "{}");
    fs.mkdirSync(full, { recursive: true });
    const file = path.join(full, (opts.prefix || "tmp-") + Math.random().toString(36).slice(2, 10) + (opts.suffix || ""));
    fs.writeFileSync(file, new Uint8Array(), { flag: "wx" });
    value = virtualOf(file);
  } else throw new Error("Unknown op: " + op);
  process.stdout.write(JSON.stringify({ ok: true, value }));
} catch (err) {
  process.stdout.write(JSON.stringify({
    ok: false,
    code: err && typeof err === "object" && "code" in err ? String(err.code) : "UNKNOWN",
    message: err instanceof Error ? err.message : String(err),
  }));
}
`;

export interface DeferredExecutionEnvOptions {
  readonly onMutate?: () => void;
  readonly initialCwd?: string;
  readonly teamScope?: TeamWorkspaceScope;
}

export function deferredExecutionEnv(
  sessionId: string,
  connect: () => Promise<ExecutionEnv>,
  options?: DeferredExecutionEnvOptions,
): ExecutionEnv {
  let opened: Promise<ExecutionEnv> | undefined;
  let remote: ExecutionEnv | undefined;
  let cwd = initialEnvCwd(options?.initialCwd, options?.teamScope);
  const open = () =>
    (opened ??= connect().then((env) => {
      remote = env;
      env.cwd = cwd;
      return env;
    }));
  const mutate = async <T>(fn: (env: ExecutionEnv) => Promise<T>): Promise<T> => {
    const env = await open();
    options?.onMutate?.();
    return fn(env);
  };
  return {
    id: `pol-sandbox:${sessionId}`,
    get cwd() {
      return remote?.cwd ?? cwd;
    },
    set cwd(next: string) {
      if (remote) remote.cwd = next;
      else {
        const path = normalizeWorkspacePath(cwd, next, options?.teamScope);
        if (path.ok) cwd = path.value.virtualPath;
      }
    },
    absolutePath: async (...args) => (await open()).absolutePath(...args),
    joinPath: async (...args) => (await open()).joinPath(...args),
    readTextFile: async (...args) => (await open()).readTextFile(...args),
    openTextLineReader: async (...args) => (await open()).openTextLineReader(...args),
    readTextLines: async (...args) => (await open()).readTextLines(...args),
    readBinaryFile: async (...args) => (await open()).readBinaryFile(...args),
    openBinaryReader: async (...args) => (await open()).openBinaryReader(...args),
    writeFile: (...args) => mutate((env) => env.writeFile(...args)),
    appendFile: (...args) => mutate((env) => env.appendFile(...args)),
    truncateFile: (...args) => mutate((env) => env.truncateFile(...args)),
    flushFile: (...args) => mutate((env) => env.flushFile(...args)),
    flushDir: (...args) => mutate((env) => env.flushDir(...args)),
    renameFile: (...args) => mutate((env) => env.renameFile(...args)),
    fileInfo: async (...args) => (await open()).fileInfo(...args),
    listDir: async (...args) => (await open()).listDir(...args),
    openDirReader: async (...args) => (await open()).openDirReader(...args),
    watch: async (...args) => (await open()).watch(...args),
    canonicalPath: async (...args) => (await open()).canonicalPath(...args),
    exists: async (...args) => (await open()).exists(...args),
    createDir: (...args) => mutate((env) => env.createDir(...args)),
    remove: (...args) => mutate((env) => env.remove(...args)),
    createTempDir: (...args) => mutate((env) => env.createTempDir(...args)),
    createTempFile: (...args) => mutate((env) => env.createTempFile(...args)),
    exec: (...args) => mutate((env) => env.exec(...args)),
    async cleanup(context) {
      const env = await opened?.catch(() => undefined);
      await env?.cleanup(context);
    },
  };
}

export async function openSandboxExecutionEnv(options: SandboxExecutionEnvOptions): Promise<ExecutionEnv> {
  if (options.sandbox.openExecutionEnv) {
    return options.sandbox.openExecutionEnv({
      sessionId: options.sessionId,
      ...(options.cwd ? { cwd: options.cwd } : {}),
      ...(options.teamScope ? { teamScope: options.teamScope } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      timeoutMs: readTimeoutMs(options.defaultTimeoutMs),
      ...(options.defaultTimeoutMs !== undefined ? { defaultTimeoutMs: options.defaultTimeoutMs } : {}),
      ...(options.allowNet ? { allowNet: options.allowNet() } : {}),
      ...(options.shellEnv ? { shellEnv: options.shellEnv } : {}),
      ...(options.onActivity ? { onActivity: options.onActivity } : {}),
    });
  }
  return createSandboxExecutionEnv(options);
}

export function createSandboxExecutionEnv(options: SandboxExecutionEnvOptions): ExecutionEnv {
  const { sandbox, sessionId } = options;
  let currentCwd = initialEnvCwd(options.cwd, options.teamScope);
  const allowNetOf = (): boolean => (options.allowNet ? options.allowNet() : true);
  const maxOutputBytes = options.maxOutputBytes ?? 256_000;

  const checkAbort = (context: Context, path?: string): Result<never, FileError> | undefined =>
    context.abortSignal?.aborted ? err(new FileError("aborted", "Operation aborted", path)) : undefined;

  const withNorm = async <T>(
    rawPath: string,
    fn: (norm: NormalizedWorkspaceTarget) => Promise<Result<T, FileError>>,
  ): Promise<Result<T, FileError>> => {
    const norm = normalizeWorkspacePath(currentCwd, rawPath, options.teamScope);
    return norm.ok ? fn(norm.value) : norm;
  };

  const runFsOp = async <T = void>(
    op: string,
    { relPath, virtualPath }: NormalizedWorkspaceTarget,
    context: Context,
    extraEnv?: Readonly<Record<string, string>>,
  ): Promise<Result<T, FileError>> => {
    const aborted = checkAbort(context, virtualPath);
    if (aborted) return aborted;
    try {
      const execRes = await sandbox.exec({
        language: "js",
        code: REMOTE_FS_SCRIPT,
        sessionId,
        cwd: WORKSPACE_ROOT,
        timeoutMs: readTimeoutMs(options.defaultTimeoutMs),
        maxOutputBytes: Math.max(maxOutputBytes, 4 * 1024 * 1024),
        allowNet: allowNetOf(),
        ...(context.abortSignal ? { signal: context.abortSignal } : {}),
        env: {
          POL_WS: WORKSPACE_ROOT,
          POL_OP: op,
          POL_REL: relPath,
          ...extraEnv,
        },
      });
      if (context.abortSignal?.aborted) return err(new FileError("aborted", "Operation aborted", virtualPath));
      if (execRes.timedOut) return err(new FileError("unknown", "Sandbox file operation timed out", virtualPath));
      const rawOut = execRes.stdout.trim();
      if (!rawOut) {
        return err(new FileError("unknown", execRes.stderr.trim() || `Sandbox exited with code ${execRes.exitCode}`, virtualPath));
      }
      const parsed = JSON.parse(rawOut) as RemoteFsReply<T>;
      return parsed.ok
        ? ok(parsed.value)
        : err(new FileError(mapNodeFsCode(parsed.code), parsed.message ?? "File operation failed", virtualPath));
    } catch (cause) {
      if (context.abortSignal?.aborted) return err(new FileError("aborted", "Operation aborted", virtualPath));
      return err(new FileError("unknown", cause instanceof Error ? cause.message : String(cause), virtualPath));
    }
  };

  const readWholeFile = (rawPath: string, noFollow: boolean, context: Context) =>
    withNorm<{ info: FileInfo; bytes: Uint8Array }>(rawPath, async (norm) => {
      const read = (offset: number, version?: string) =>
        runFsOp<{ info: FileInfo; version: string; base64: string }>("read", norm, context, {
          ...(noFollow ? { POL_ARG: "nofollow" } : {}),
          POL_OFFSET: String(offset),
          ...(version ? { POL_VERSION: version } : {}),
        });
      const first = await read(0);
      if (!first.ok) return first;
      const { info, version, base64 } = first.value;
      if (!Number.isSafeInteger(info.size) || info.size < 0 || info.size > MAX_WORKSPACE_TRANSFER_BYTES)
        return err(new FileError("invalid", "Invalid file size or workspace transfer limit exceeded", rawPath));
      const bytes = new Uint8Array(info.size);
      let block = Buffer.from(base64, "base64");
      let offset = 0;
      for (;;) {
        if (block.length > bytes.length - offset) return err(new FileError("invalid", "File changed during read", rawPath));
        bytes.set(block, offset);
        offset += block.length;
        if (offset === bytes.length) return ok({ info, bytes });

        const next = await read(offset, version);
        if (!next.ok) return next;
        block = Buffer.from(next.value.base64, "base64");
        if (!block.length || next.value.version !== version) return err(new FileError("invalid", "File changed during read", rawPath));
      }
    });

  const write = (op: "write" | "append", path: string, content: string | Uint8Array, context: Context) =>
    withNorm<void>(path, async (norm) => {
      if (norm.relPath === ".") {
        const action = op === "write" ? "overwrite" : "append to";
        return err(new FileError("is_directory", `Cannot ${action} workspace root directory`, norm.virtualPath));
      }
      const aborted = checkAbort(context, norm.virtualPath);
      if (aborted) return aborted;
      const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
      if (op === "append" || !sandbox.stageFiles) return runFsOp(op, norm, context, { POL_ARG: Buffer.from(bytes).toString("base64") });
      try {
        await sandbox.stageFiles(
          sessionId,
          [{ path: norm.relPath, bytes }],
          readTimeoutMs(options.defaultTimeoutMs),
          context.abortSignal,
          allowNetOf(),
        );
        return ok(undefined);
      } catch (cause) {
        return (
          checkAbort(context, norm.virtualPath) ??
          err(new FileError("unknown", cause instanceof Error ? cause.message : String(cause), norm.virtualPath))
        );
      }
    });

  const tmpRoot = { relPath: ".pol-tmp", virtualPath: `${WORKSPACE_ROOT}/.pol-tmp` };
  const env: ExecutionEnv = {
    id: `pol-sandbox:${sessionId}`,
    get cwd() {
      return currentCwd;
    },
    set cwd(next: string) {
      const norm = normalizeWorkspacePath(currentCwd, next, options.teamScope);
      if (norm.ok) currentCwd = norm.value.virtualPath;
    },

    async absolutePath(rawPath: string, context: Context): Promise<Result<string, FileError>> {
      const aborted = checkAbort(context, rawPath);
      if (aborted) return aborted;
      const norm = normalizeWorkspacePath(currentCwd, rawPath, options.teamScope);
      return norm.ok ? ok(norm.value.virtualPath) : norm;
    },

    async joinPath(parts: string[], context: Context): Promise<Result<string, FileError>> {
      return joinWorkspaceParts(currentCwd, parts, options.teamScope, context);
    },

    async readTextFile(rawPath: string, context: Context): Promise<Result<string, FileError>> {
      const read = await readWholeFile(rawPath, false, context);
      return read.ok ? ok(new TextDecoder("utf-8").decode(read.value.bytes)) : read;
    },

    async openTextLineReader(rawPath: string, context: Context): Promise<Result<TextLineReader, FileError>> {
      const textRes = await env.readTextFile(rawPath, context);
      if (!textRes.ok) return textRes;
      const raw = textRes.value;
      let offset = 0;
      let closed = false;
      return ok({
        async readLine(ctx: Context) {
          const aborted = checkAbort(ctx, rawPath);
          if (aborted) return aborted;
          if (closed || offset >= raw.length) return ok(undefined);
          const nl = raw.indexOf("\n", offset);
          if (nl === -1) {
            const text = raw.slice(offset);
            offset = raw.length;
            return ok({ text, terminated: false });
          }
          const lineEnd = nl > offset && raw[nl - 1] === "\r" ? nl - 1 : nl;
          const text = raw.slice(offset, lineEnd);
          offset = nl + 1;
          return ok({ text, terminated: true });
        },
        async close() {
          closed = true;
        },
      });
    },

    async readTextLines(rawPath: string, opts: { maxLines?: number } | undefined, context: Context): Promise<Result<string[], FileError>> {
      const readerRes = await env.openTextLineReader(rawPath, context);
      if (!readerRes.ok) return readerRes;
      const lines: string[] = [];
      const maxLines = opts?.maxLines ?? Number.POSITIVE_INFINITY;
      try {
        while (lines.length < maxLines) {
          const next = await readerRes.value.readLine(context);
          if (!next.ok) return next;
          if (!next.value) break;
          lines.push(next.value.text);
        }
        return ok(lines);
      } finally {
        await readerRes.value.close(context);
      }
    },

    async readBinaryFile(rawPath: string, context: Context): Promise<Result<Uint8Array, FileError>> {
      const read = await readWholeFile(rawPath, false, context);
      return read.ok ? ok(read.value.bytes) : read;
    },

    async openBinaryReader(
      rawPath: string,
      opts: { noFollow?: boolean } | undefined,
      context: Context,
    ): Promise<Result<BinaryReader, FileError>> {
      const loaded = await readWholeFile(rawPath, opts?.noFollow === true, context);
      if (!loaded.ok) return loaded;
      const { info: snapshotInfo, bytes: snapshotBytes } = loaded.value;
      let closed = false;
      const guardOpen = (ctx: Context) =>
        checkAbort(ctx, rawPath) ?? (closed ? err(new FileError("invalid", "Reader is closed", rawPath)) : undefined);
      return ok({
        async info(ctx: Context) {
          return guardOpen(ctx) ?? ok(snapshotInfo);
        },
        async read(offset: number, length: number, ctx: Context) {
          const blocked = guardOpen(ctx);
          if (blocked) return blocked;
          if (offset < 0 || length < 0) return err(new FileError("invalid", "Negative read offset or length", rawPath));
          if (offset >= snapshotBytes.byteLength || length === 0) return ok(new Uint8Array(0));
          return ok(snapshotBytes.subarray(offset, Math.min(snapshotBytes.byteLength, offset + length)));
        },
        async scanLines(scanOpts: { startLine: number; endLine?: number }, ctx: Context) {
          const blocked = guardOpen(ctx);
          if (blocked) return blocked;
          const scanner = new LineScanner(scanOpts.startLine, scanOpts.endLine);
          scanner.push(snapshotBytes);
          return ok(scanner.finish());
        },
        async close() {
          closed = true;
        },
      });
    },

    writeFile: (path, content, ctx) => write("write", path, content, ctx),
    appendFile: (path, content, ctx) => write("append", path, content, ctx),
    truncateFile: (path, size, ctx) =>
      withNorm(path, (norm) => runFsOp("truncate", norm, ctx, { POL_ARG: String(Math.max(0, Math.trunc(size))) })),

    async flushFile(_rawPath: string, context: Context): Promise<Result<void, FileError>> {
      return checkAbort(context) ?? ok(undefined);
    },

    async flushDir(rawPath: string, context: Context): Promise<Result<void, FileError>> {
      const aborted = checkAbort(context, rawPath);
      if (aborted) return aborted;
      return withNorm(rawPath, async () => ok(undefined));
    },

    renameFile: (source, destination, ctx) =>
      withNorm(source, (src) => withNorm(destination, (dst) => runFsOp("rename", src, ctx, { POL_REL2: dst.relPath }))),

    fileInfo: (path, ctx) => withNorm(path, (norm) => runFsOp<FileInfo>("info", norm, ctx)),
    listDir: (path, ctx) => withNorm(path, (norm) => runFsOp<FileInfo[]>("listdir", norm, ctx)),

    async openDirReader(rawPath: string, context: Context): Promise<Result<DirReader, FileError>> {
      const listRes = await env.listDir(rawPath, context);
      if (!listRes.ok) return listRes;
      const all = listRes.value;
      let cursor = 0;
      let closed = false;
      return ok({
        async next(maxEntries: number, ctx: Context) {
          const aborted = checkAbort(ctx, rawPath);
          if (aborted) return aborted;
          if (closed) return err(new FileError("invalid", "Directory reader is closed", rawPath));
          const entries = all.slice(cursor, cursor + Math.max(1, Math.trunc(maxEntries)));
          cursor += entries.length;
          return ok({ entries, done: cursor >= all.length });
        },
        async close() {
          closed = true;
        },
      });
    },

    async watch(
      _targets: readonly WatchTarget[],
      _onChange: (change: FileChange) => void,
      context: Context,
    ): Promise<Result<FileWatcher, FileError>> {
      return checkAbort(context) ?? ok({ mode: "polling", async stop() {} });
    },

    canonicalPath: (path, ctx) => withNorm(path, (norm) => runFsOp<string>("canonical", norm, ctx)),
    exists: (path, ctx) => withNorm(path, (norm) => runFsOp<boolean>("exists", norm, ctx)),
    createDir: (path, opts, ctx) =>
      withNorm(path, (norm) => runFsOp("mkdir", norm, ctx, { POL_ARG: opts?.recursive ? "recursive" : "single" })),

    remove: (path, opts, ctx) =>
      withNorm(path, async (norm) =>
        norm.relPath === "."
          ? err(new FileError("permission_denied", "Cannot remove workspace root directory", norm.virtualPath))
          : runFsOp("remove", norm, ctx, { POL_ARG: JSON.stringify({ recursive: opts?.recursive === true, force: opts?.force === true }) }),
      ),

    createTempDir: (prefix, ctx) => runFsOp<string>("mkdtemp", tmpRoot, ctx, { POL_ARG: prefix ?? "tmp-" }),
    createTempFile: (opts, ctx) =>
      runFsOp<string>("mktemp", tmpRoot, ctx, {
        POL_ARG: JSON.stringify({ prefix: opts?.prefix ?? "tmp-", suffix: opts?.suffix ?? "" }),
      }),

    async exec(
      command: string | readonly string[],
      execOpts: ShellExecOptions | undefined,
      context: Context,
    ): Promise<Result<ShellExecResult, ExecutionError>> {
      const target = resolveExecTarget(currentCwd, command, execOpts, options.defaultTimeoutMs, options.teamScope, context);
      if (!target.ok) return target;
      const code = typeof command === "string" ? command : (command as readonly string[]).map(shellQuote).join(" ");
      const timeoutMs = Math.max(1, Math.trunc(target.value.timeoutSec * 1_000));
      const cleanEnv: Record<string, string> = {};
      for (const src of [options.shellEnv, execOpts?.env]) {
        if (!src) continue;
        for (const [k, v] of Object.entries(src)) {
          if (/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k) && typeof v === "string") cleanEnv[k] = v;
        }
      }
      try {
        const res = await withActivityHeartbeat(options.onActivity, () =>
          sandbox.exec({
            language: "sh",
            code,
            sessionId,
            cwd: target.value.cwd.virtualPath,
            timeoutMs,
            maxOutputBytes,
            allowNet: allowNetOf(),
            ...(context.abortSignal ? { signal: context.abortSignal } : {}),
            ...(Object.keys(cleanEnv).length > 0 ? { env: cleanEnv } : {}),
          }),
        );
        if (context.abortSignal?.aborted) return err(new ExecutionError("aborted", "Command aborted"));
        const combined =
          res.stdout && res.stderr ? `${res.stdout}${res.stdout.endsWith("\n") ? "" : "\n"}${res.stderr}` : `${res.stdout}${res.stderr}`;
        let spillPath: string | undefined;
        if (execOpts?.spill && combined.length > 0) {
          let lines = 1;
          for (let i = 0; i < combined.length; i++) {
            if (combined.charCodeAt(i) === 10) lines++;
          }
          if (Buffer.byteLength(combined, "utf8") > execOpts.spill.afterBytes || lines > execOpts.spill.afterLines) {
            const candidate = `${WORKSPACE_ROOT}/.pol-tmp/spill-${randomUUID()}.log`;
            if ((await env.writeFile(candidate, combined, context)).ok) spillPath = candidate;
          }
        }
        if (res.stdout) execOpts?.onOutput?.(res.stdout, context, { stream: "stdout" });
        if (res.stderr) execOpts?.onOutput?.(res.stderr, context, { stream: "stderr" });
        if (res.timedOut) {
          const timeoutErr = new ExecutionError("timeout", `Command timed out after ${Math.round(timeoutMs / 1000)}s`);
          if (spillPath) timeoutErr.spillPath = spillPath;
          return err(timeoutErr);
        }
        return ok({ exitCode: res.exitCode, ...(spillPath ? { spillPath } : {}) });
      } catch (cause) {
        if (context.abortSignal?.aborted) return err(new ExecutionError("aborted", "Command aborted"));
        return err(
          new ExecutionError("unknown", cause instanceof Error ? cause.message : String(cause), cause instanceof Error ? cause : undefined),
        );
      }
    },

    async cleanup(): Promise<void> {},
  };

  return env;
}
