import { randomUUID } from "node:crypto";
import { posix } from "node:path";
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
  type FileKind,
  type FileWatcher,
  LineScanner,
  ok,
  type Result,
  type ShellExecOptions,
  type ShellExecResult,
  type TextLineReader,
  type WatchTarget,
} from "@earendil-works/pi-durable/env";
import type { SandboxBackend } from "./sandbox.ts";

export const WORKSPACE_ROOT = "/workspace";

export interface SandboxExecutionEnvOptions {
  readonly sandbox: SandboxBackend;
  readonly sessionId: string;
  readonly cwd?: string;
  readonly defaultTimeoutMs?: number | (() => number);
  readonly maxOutputBytes?: number;
  readonly allowNet?: () => boolean;
  readonly defaultEnv?: () => Readonly<Record<string, string>>;
}

function readTimeoutMs(raw: number | (() => number) | undefined): number {
  const val = typeof raw === "function" ? raw() : raw;
  return typeof val === "number" && Number.isFinite(val) && val >= 1_000 ? Math.trunc(val) : 120_000;
}

function normalizeWorkspacePath(
  cwd: string,
  rawPath: string,
): Result<{ readonly virtualPath: string; readonly relPath: string }, FileError> {
  if (!rawPath || rawPath.includes("\u0000")) {
    return err(new FileError("invalid", "Path must be a non-empty string without null bytes", rawPath));
  }
  const base = cwd.startsWith(WORKSPACE_ROOT) ? cwd : WORKSPACE_ROOT;
  let candidate = rawPath.trim();
  if (candidate === "~") candidate = WORKSPACE_ROOT;
  else if (candidate.startsWith("~/")) candidate = posix.join(WORKSPACE_ROOT, candidate.slice(2));
  const resolved = candidate.startsWith("/") ? posix.normalize(candidate) : posix.resolve(base, candidate);
  if (resolved !== WORKSPACE_ROOT && !resolved.startsWith(`${WORKSPACE_ROOT}/`)) {
    return err(new FileError("permission_denied", `Path escapes ${WORKSPACE_ROOT}: ${rawPath}`, rawPath));
  }
  const relPath = resolved === WORKSPACE_ROOT ? "." : resolved.slice(WORKSPACE_ROOT.length + 1);
  return ok({ virtualPath: resolved, relPath });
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

function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'"'"'`)}'`;
}

interface RemoteFsReply<T> {
  readonly ok: boolean;
  readonly value?: T;
  readonly code?: string;
  readonly message?: string;
}

const REMOTE_FS_SCRIPT = `
import fs from "node:fs";
import path from "node:path";

const wsRaw = path.resolve(process.env.POL_WS || "/workspace");
const ws = fs.existsSync(wsRaw) ? fs.realpathSync(wsRaw) : wsRaw;
const op = process.env.POL_OP || "";
const rel = process.env.POL_REL || ".";
const rel2 = process.env.POL_REL2 || ".";
const arg = process.env.POL_ARG || "";

function targetOf(r) {
  const full = r === "." ? ws : path.resolve(ws, r);
  if (full !== ws && !full.startsWith(ws + path.sep)) {
    const e = new Error("Path escapes workspace");
    e.code = "EPERM";
    throw e;
  }
  return full;
}

function virtualOf(full) {
  if (full === ws) return "/workspace";
  const sub = path.relative(ws, full).split(path.sep).join("/");
  return "/workspace/" + sub;
}

function kindOf(st) {
  if (st.isFile()) return "file";
  if (st.isDirectory()) return "directory";
  if (st.isSymbolicLink()) return "symlink";
  return null;
}

function infoOf(full, st) {
  const kind = kindOf(st);
  if (!kind) {
    const e = new Error("Unsupported file type");
    e.code = "EINVAL";
    throw e;
  }
  const v = virtualOf(full);
  return {
    name: path.posix.basename(v),
    path: v,
    kind,
    size: Number(st.size),
    mtimeMs: Number(st.mtimeMs),
  };
}

try {
  const full = targetOf(rel);
  let value;
  if (op === "exists") {
    value = fs.existsSync(full);
  } else if (op === "info") {
    const st = arg === "nofollow" ? fs.lstatSync(full) : fs.statSync(full);
    value = infoOf(full, st);
  } else if (op === "canonical") {
    const real = fs.realpathSync(full);
    if (real !== ws && !real.startsWith(ws + path.sep)) {
      const e = new Error("Symlink target escapes workspace");
      e.code = "EPERM";
      throw e;
    }
    value = virtualOf(real);
  } else if (op === "read") {
    const st = arg === "nofollow" ? fs.lstatSync(full) : fs.statSync(full);
    if (st.isDirectory()) {
      const e = new Error("Is a directory");
      e.code = "EISDIR";
      throw e;
    }
    if (arg === "nofollow" && st.isSymbolicLink()) {
      const e = new Error("Symbolic link not allowed");
      e.code = "EINVAL";
      throw e;
    }
    if (!st.isFile()) {
      const e = new Error("Not a regular file");
      e.code = "EINVAL";
      throw e;
    }
    const bytes = fs.readFileSync(full);
    value = {
      info: infoOf(full, st),
      base64: bytes.toString("base64"),
    };
  } else if (op === "write") {
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, Buffer.from(arg, "base64"));
    value = null;
  } else if (op === "append") {
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.appendFileSync(full, Buffer.from(arg, "base64"));
    value = null;
  } else if (op === "truncate") {
    fs.truncateSync(full, Number(arg));
    value = null;
  } else if (op === "rename") {
    const dst = targetOf(rel2);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.renameSync(full, dst);
    value = null;
  } else if (op === "listdir") {
    const names = fs.readdirSync(full);
    const entries = [];
    for (const name of names) {
      const child = path.join(full, name);
      let st;
      try {
        st = fs.lstatSync(child);
      } catch {
        continue;
      }
      const kind = kindOf(st);
      if (!kind) continue;
      entries.push({
        name,
        path: virtualOf(child),
        kind,
        size: Number(st.size),
        mtimeMs: Number(st.mtimeMs),
      });
    }
    value = entries;
  } else if (op === "mkdir") {
    fs.mkdirSync(full, { recursive: arg === "recursive" });
    value = null;
  } else if (op === "remove") {
    const flags = JSON.parse(arg || "{}");
    fs.rmSync(full, { recursive: Boolean(flags.recursive), force: Boolean(flags.force) });
    value = null;
  } else if (op === "mkdtemp") {
    fs.mkdirSync(full, { recursive: true });
    const created = fs.mkdtempSync(path.join(full, arg || "tmp-"));
    value = virtualOf(created);
  } else if (op === "mktemp") {
    const opts = JSON.parse(arg || "{}");
    fs.mkdirSync(full, { recursive: true });
    const file = path.join(full, (opts.prefix || "tmp-") + Math.random().toString(36).slice(2, 10) + (opts.suffix || ""));
    fs.writeFileSync(file, new Uint8Array(), { flag: "wx" });
    value = virtualOf(file);
  } else {
    throw new Error("Unknown op: " + op);
  }
  process.stdout.write(JSON.stringify({ ok: true, value }));
} catch (err) {
  process.stdout.write(JSON.stringify({
    ok: false,
    code: err && typeof err === "object" && "code" in err ? String(err.code) : "UNKNOWN",
    message: err instanceof Error ? err.message : String(err),
  }));
}
`;

export function createSandboxExecutionEnv(options: SandboxExecutionEnvOptions): ExecutionEnv {
  const { sandbox, sessionId } = options;
  let currentCwd = options.cwd?.startsWith(WORKSPACE_ROOT) ? posix.normalize(options.cwd) : WORKSPACE_ROOT;
  const allowNetOf = (): boolean => (options.allowNet ? options.allowNet() : true);
  const maxOutputBytes = options.maxOutputBytes ?? 256_000;

  const checkAbort = (context: Context, path?: string): Result<never, FileError> | undefined =>
    context.abortSignal?.aborted ? err(new FileError("aborted", "Operation aborted", path)) : undefined;

  const runFsOp = async <T>(
    op: string,
    relPath: string,
    virtualPath: string,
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
      if (context.abortSignal?.aborted) {
        return err(new FileError("aborted", "Operation aborted", virtualPath));
      }
      if (execRes.timedOut) {
        return err(new FileError("unknown", "Sandbox file operation timed out", virtualPath));
      }
      const rawOut = execRes.stdout.trim();
      if (!rawOut) {
        return err(new FileError("unknown", execRes.stderr.trim() || `Sandbox exited with code ${execRes.exitCode}`, virtualPath));
      }
      const parsed = JSON.parse(rawOut) as RemoteFsReply<T>;
      if (!parsed.ok) {
        return err(new FileError(mapNodeFsCode(parsed.code), parsed.message ?? "File operation failed", virtualPath));
      }
      return ok(parsed.value as T);
    } catch (cause) {
      if (context.abortSignal?.aborted) {
        return err(new FileError("aborted", "Operation aborted", virtualPath));
      }
      return err(new FileError("unknown", cause instanceof Error ? cause.message : String(cause), virtualPath));
    }
  };

  const readWholeFile = async (
    rawPath: string,
    noFollow: boolean,
    context: Context,
  ): Promise<Result<{ readonly info: FileInfo; readonly bytes: Uint8Array }, FileError>> => {
    const norm = normalizeWorkspacePath(currentCwd, rawPath);
    if (!norm.ok) return norm;
    const reply = await runFsOp<{ readonly info: FileInfo; readonly base64: string }>(
      "read",
      norm.value.relPath,
      norm.value.virtualPath,
      context,
      noFollow ? { POL_ARG: "nofollow" } : undefined,
    );
    if (!reply.ok) return reply;
    return ok({
      info: reply.value.info,
      bytes: new Uint8Array(Buffer.from(reply.value.base64, "base64")),
    });
  };

  const env: ExecutionEnv = {
    id: `pol-sandbox:${sessionId}`,
    get cwd() {
      return currentCwd;
    },
    set cwd(next: string) {
      const norm = normalizeWorkspacePath(currentCwd, next);
      if (norm.ok) currentCwd = norm.value.virtualPath;
    },

    async absolutePath(rawPath: string, context: Context): Promise<Result<string, FileError>> {
      const aborted = checkAbort(context, rawPath);
      if (aborted) return aborted;
      const norm = normalizeWorkspacePath(currentCwd, rawPath);
      return norm.ok ? ok(norm.value.virtualPath) : norm;
    },

    async joinPath(parts: string[], context: Context): Promise<Result<string, FileError>> {
      const aborted = checkAbort(context);
      if (aborted) return aborted;
      if (parts.length === 0) return ok(currentCwd);
      return normalizeWorkspacePath(currentCwd, posix.join(...parts)).ok
        ? ok(posix.normalize(parts[0]?.startsWith("/") ? posix.join(...parts) : posix.resolve(currentCwd, posix.join(...parts))))
        : err(new FileError("permission_denied", `Joined path escapes ${WORKSPACE_ROOT}`));
    },

    async readTextFile(rawPath: string, context: Context): Promise<Result<string, FileError>> {
      const read = await readWholeFile(rawPath, false, context);
      if (!read.ok) return read;
      return ok(new TextDecoder("utf-8").decode(read.value.bytes));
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
      const snapshotInfo = loaded.value.info;
      const snapshotBytes = loaded.value.bytes;
      let closed = false;
      return ok({
        async info(ctx: Context) {
          const aborted = checkAbort(ctx, rawPath);
          if (aborted) return aborted;
          if (closed) return err(new FileError("invalid", "Reader is closed", rawPath));
          return ok(snapshotInfo);
        },
        async read(offset: number, length: number, ctx: Context) {
          const aborted = checkAbort(ctx, rawPath);
          if (aborted) return aborted;
          if (closed) return err(new FileError("invalid", "Reader is closed", rawPath));
          if (offset < 0 || length < 0) return err(new FileError("invalid", "Negative read offset or length", rawPath));
          if (offset >= snapshotBytes.byteLength || length === 0) return ok(new Uint8Array(0));
          const end = Math.min(snapshotBytes.byteLength, offset + length);
          return ok(snapshotBytes.subarray(offset, end));
        },
        async scanLines(scanOpts: { startLine: number; endLine?: number }, ctx: Context) {
          const aborted = checkAbort(ctx, rawPath);
          if (aborted) return aborted;
          if (closed) return err(new FileError("invalid", "Reader is closed", rawPath));
          const scanner = new LineScanner(scanOpts.startLine, scanOpts.endLine);
          scanner.push(snapshotBytes);
          return ok(scanner.finish());
        },
        async close() {
          closed = true;
        },
      });
    },

    async writeFile(rawPath: string, content: string | Uint8Array, context: Context): Promise<Result<void, FileError>> {
      const norm = normalizeWorkspacePath(currentCwd, rawPath);
      if (!norm.ok) return norm;
      if (norm.value.relPath === ".") {
        return err(new FileError("is_directory", "Cannot overwrite workspace root directory", norm.value.virtualPath));
      }
      const aborted = checkAbort(context, norm.value.virtualPath);
      if (aborted) return aborted;
      const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
      if (sandbox.stageFiles) {
        try {
          await sandbox.stageFiles(
            sessionId,
            [{ path: norm.value.relPath, bytes }],
            readTimeoutMs(options.defaultTimeoutMs),
            context.abortSignal,
            allowNetOf(),
          );
          return ok(undefined);
        } catch (cause) {
          if (context.abortSignal?.aborted) {
            return err(new FileError("aborted", "Operation aborted", norm.value.virtualPath));
          }
          return err(new FileError("unknown", cause instanceof Error ? cause.message : String(cause), norm.value.virtualPath));
        }
      }
      const res = await runFsOp<null>("write", norm.value.relPath, norm.value.virtualPath, context, {
        POL_ARG: Buffer.from(bytes).toString("base64"),
      });
      return res.ok ? ok(undefined) : res;
    },

    async appendFile(rawPath: string, content: string | Uint8Array, context: Context): Promise<Result<void, FileError>> {
      const norm = normalizeWorkspacePath(currentCwd, rawPath);
      if (!norm.ok) return norm;
      if (norm.value.relPath === ".") {
        return err(new FileError("is_directory", "Cannot append to workspace root directory", norm.value.virtualPath));
      }
      const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
      const res = await runFsOp<null>("append", norm.value.relPath, norm.value.virtualPath, context, {
        POL_ARG: Buffer.from(bytes).toString("base64"),
      });
      return res.ok ? ok(undefined) : res;
    },

    async truncateFile(rawPath: string, size: number, context: Context): Promise<Result<void, FileError>> {
      const norm = normalizeWorkspacePath(currentCwd, rawPath);
      if (!norm.ok) return norm;
      const res = await runFsOp<null>("truncate", norm.value.relPath, norm.value.virtualPath, context, {
        POL_ARG: String(Math.max(0, Math.trunc(size))),
      });
      return res.ok ? ok(undefined) : res;
    },

    async flushFile(_rawPath: string, context: Context): Promise<Result<void, FileError>> {
      const aborted = checkAbort(context);
      return aborted ?? ok(undefined);
    },

    async renameFile(sourcePath: string, destinationPath: string, context: Context): Promise<Result<void, FileError>> {
      const src = normalizeWorkspacePath(currentCwd, sourcePath);
      if (!src.ok) return src;
      const dst = normalizeWorkspacePath(currentCwd, destinationPath);
      if (!dst.ok) return dst;
      const res = await runFsOp<null>("rename", src.value.relPath, src.value.virtualPath, context, {
        POL_REL2: dst.value.relPath,
      });
      return res.ok ? ok(undefined) : res;
    },

    async fileInfo(rawPath: string, context: Context): Promise<Result<FileInfo, FileError>> {
      const norm = normalizeWorkspacePath(currentCwd, rawPath);
      if (!norm.ok) return norm;
      return runFsOp<FileInfo>("info", norm.value.relPath, norm.value.virtualPath, context);
    },

    async listDir(rawPath: string, context: Context): Promise<Result<FileInfo[], FileError>> {
      const norm = normalizeWorkspacePath(currentCwd, rawPath);
      if (!norm.ok) return norm;
      return runFsOp<FileInfo[]>("listdir", norm.value.relPath, norm.value.virtualPath, context);
    },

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
          const step = Math.max(1, Math.trunc(maxEntries));
          const entries = all.slice(cursor, cursor + step);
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
      const aborted = checkAbort(context);
      if (aborted) return aborted;
      return ok({
        mode: "polling",
        async stop() {
          return;
        },
      });
    },

    async canonicalPath(rawPath: string, context: Context): Promise<Result<string, FileError>> {
      const norm = normalizeWorkspacePath(currentCwd, rawPath);
      if (!norm.ok) return norm;
      return runFsOp<string>("canonical", norm.value.relPath, norm.value.virtualPath, context);
    },

    async exists(rawPath: string, context: Context): Promise<Result<boolean, FileError>> {
      const norm = normalizeWorkspacePath(currentCwd, rawPath);
      if (!norm.ok) return norm;
      return runFsOp<boolean>("exists", norm.value.relPath, norm.value.virtualPath, context);
    },

    async createDir(rawPath: string, opts: { recursive?: boolean } | undefined, context: Context): Promise<Result<void, FileError>> {
      const norm = normalizeWorkspacePath(currentCwd, rawPath);
      if (!norm.ok) return norm;
      const res = await runFsOp<null>("mkdir", norm.value.relPath, norm.value.virtualPath, context, {
        POL_ARG: opts?.recursive ? "recursive" : "single",
      });
      return res.ok ? ok(undefined) : res;
    },

    async remove(
      rawPath: string,
      opts: { recursive?: boolean; force?: boolean } | undefined,
      context: Context,
    ): Promise<Result<void, FileError>> {
      const norm = normalizeWorkspacePath(currentCwd, rawPath);
      if (!norm.ok) return norm;
      if (norm.value.relPath === ".") {
        return err(new FileError("permission_denied", "Cannot remove workspace root directory", norm.value.virtualPath));
      }
      const res = await runFsOp<null>("remove", norm.value.relPath, norm.value.virtualPath, context, {
        POL_ARG: JSON.stringify({ recursive: opts?.recursive === true, force: opts?.force === true }),
      });
      return res.ok ? ok(undefined) : res;
    },

    async createTempDir(prefix: string | undefined, context: Context): Promise<Result<string, FileError>> {
      return runFsOp<string>("mkdtemp", ".pol-tmp", `${WORKSPACE_ROOT}/.pol-tmp`, context, {
        POL_ARG: prefix ?? "tmp-",
      });
    },

    async createTempFile(opts: { prefix?: string; suffix?: string } | undefined, context: Context): Promise<Result<string, FileError>> {
      return runFsOp<string>("mktemp", ".pol-tmp", `${WORKSPACE_ROOT}/.pol-tmp`, context, {
        POL_ARG: JSON.stringify({ prefix: opts?.prefix ?? "tmp-", suffix: opts?.suffix ?? "" }),
      });
    },

    async exec(
      command: string | readonly string[],
      execOpts: ShellExecOptions | undefined,
      context: Context,
    ): Promise<Result<ShellExecResult, ExecutionError>> {
      if (context.abortSignal?.aborted) {
        return err(new ExecutionError("aborted", "Command aborted"));
      }
      if (Array.isArray(command) && command.length === 0) {
        return err(new ExecutionError("spawn_error", "Empty command array"));
      }
      const code = typeof command === "string" ? command : (command as readonly string[]).map(shellQuote).join(" ");
      const cwdNorm: Result<{ readonly virtualPath: string; readonly relPath: string }, FileError> = execOpts?.cwd
        ? normalizeWorkspacePath(currentCwd, execOpts.cwd)
        : ok({ virtualPath: currentCwd, relPath: "." });
      if (!cwdNorm.ok) {
        return err(new ExecutionError("spawn_error", cwdNorm.error.message, cwdNorm.error));
      }
      let timeoutMs = readTimeoutMs(options.defaultTimeoutMs);
      if (execOpts?.timeout !== undefined) {
        if (!Number.isFinite(execOpts.timeout) || execOpts.timeout <= 0) {
          return err(new ExecutionError("timeout", "Invalid timeout: must be a positive number of seconds"));
        }
        timeoutMs = Math.trunc(execOpts.timeout * 1_000);
      }
      const cleanEnv: Record<string, string> = {};
      const mergedEnv = { ...(options.defaultEnv ? options.defaultEnv() : {}), ...(execOpts?.env ?? {}) };
      for (const [k, v] of Object.entries(mergedEnv)) {
        if (/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k) && typeof v === "string") {
          cleanEnv[k] = v;
        }
      }
      try {
        const res = await sandbox.exec({
          language: "sh",
          code,
          sessionId,
          cwd: cwdNorm.value.virtualPath,
          timeoutMs,
          maxOutputBytes,
          allowNet: allowNetOf(),
          ...(context.abortSignal ? { signal: context.abortSignal } : {}),
          ...(Object.keys(cleanEnv).length > 0 ? { env: cleanEnv } : {}),
        });
        if (context.abortSignal?.aborted) {
          return err(new ExecutionError("aborted", "Command aborted"));
        }
        const combined =
          res.stdout && res.stderr ? `${res.stdout}${res.stdout.endsWith("\n") ? "" : "\n"}${res.stderr}` : `${res.stdout}${res.stderr}`;
        let spillPath: string | undefined;
        if (execOpts?.spill && combined.length > 0) {
          const byteLen = Buffer.byteLength(combined, "utf8");
          let lines = 1;
          for (let i = 0; i < combined.length; i++) {
            if (combined.charCodeAt(i) === 10) lines++;
          }
          if (byteLen > execOpts.spill.afterBytes || lines > execOpts.spill.afterLines) {
            const candidate = `${WORKSPACE_ROOT}/.pol-tmp/spill-${randomUUID()}.log`;
            const wrote = await env.writeFile(candidate, combined, context);
            if (wrote.ok) spillPath = candidate;
          }
        }
        if (res.stdout) execOpts?.onOutput?.(res.stdout, context, { stream: "stdout" });
        if (res.stderr) execOpts?.onOutput?.(res.stderr, context, { stream: "stderr" });
        if (res.timedOut) {
          const timeoutErr = new ExecutionError("timeout", `Command timed out after ${Math.round(timeoutMs / 1000)}s`);
          if (spillPath) timeoutErr.spillPath = spillPath;
          return err(timeoutErr);
        }
        return ok({
          exitCode: res.exitCode,
          ...(spillPath ? { spillPath } : {}),
        });
      } catch (cause) {
        if (context.abortSignal?.aborted) {
          return err(new ExecutionError("aborted", "Command aborted"));
        }
        return err(
          new ExecutionError("unknown", cause instanceof Error ? cause.message : String(cause), cause instanceof Error ? cause : undefined),
        );
      }
    },

    async cleanup(): Promise<void> {
      return;
    },
  };

  return env;
}

export type { FileKind };
