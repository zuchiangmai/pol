import { spawnSync } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  createReadStream,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, posix, relative, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import {
  type ExecutionEnv,
  ExecutionError,
  err,
  FileError,
  ok,
  type Result,
  type ShellExecOptions,
  type ShellExecResult,
  type ShellOutputInfo,
  type WatchTarget,
} from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { Connection, RemoteExecutionEnv, type SshTarget, sshConnection } from "@earendil-works/pi-env";
import { quote as shellQuote, type VM } from "@exedev/sdk";
import {
  EXECUTION_LEASE_MS,
  needsWorkspaceRestore,
  resolveBotWorkspacePath,
  shouldSkipPortableWorkspaceFile,
  teamBotWorkspaceDirectory,
  WorkspacePathError,
} from "rakazo-computer";
import { createStreamingRedactor, redactKeptToolText } from "rakazo-context";
import {
  type CloudComputers,
  type CloudGatewayEndpoint,
  type ManagedGatewayTransport,
  openPiEnvWebSocketTransport,
  SyncGatewayFileClient,
} from "./cloud-computers.ts";
import type { DemosConnection } from "./connection.ts";
import { confineFiles, pathInside } from "./workspace-files.ts";

type StoreDatabase = DatabaseSync | DemosConnection;

const MAX_SNAPSHOT_INPUT_FILE_BYTES = 16 * 1024 * 1024;
const MAX_LOCAL_MIRROR_BYTES = 32 * 1024 * 1024;
export const REMOTE_EXEC_ABORT_FALLBACK_MS = 2_000;

export class AgentSecretVault {
  readonly #db: StoreDatabase;
  readonly #masterKey: Buffer;

  constructor(db: StoreDatabase, dataDir: string) {
    this.#db = db;
    this.#masterKey = AgentSecretVault.#loadOrCreateMasterKey(join(dataDir, "vault.key"));
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS demos_vault_secrets (
        owner_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        name TEXT NOT NULL,
        iv BLOB NOT NULL,
        tag BLOB NOT NULL,
        ciphertext BLOB NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner_id, bot_id, name)
      ) STRICT;
    `);
  }

  static #loadOrCreateMasterKey(keyFile: string): Buffer {
    if (existsSync(keyFile)) {
      const raw = readFileSync(keyFile, "utf8").trim();
      if (raw.length === 64) return Buffer.from(raw, "hex");
    }
    mkdirSync(dirname(keyFile), { recursive: true });
    const key = randomBytes(32);
    writeFileSync(keyFile, key.toString("hex"), { mode: 0o600 });
    return key;
  }

  putSecret(ownerId: string, botId: string, name: string, plainValue: string, now = Date.now()): void {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#masterKey, iv);
    const ciphertext = Buffer.concat([cipher.update(plainValue, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    this.#db
      .prepare(
        `INSERT INTO demos_vault_secrets (owner_id, bot_id, name, iv, tag, ciphertext, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(owner_id, bot_id, name) DO UPDATE SET
           iv = excluded.iv, tag = excluded.tag, ciphertext = excluded.ciphertext, updated_at = excluded.updated_at`,
      )
      .run(ownerId, botId, name, iv, tag, ciphertext, now);
  }

  getSecret(ownerId: string, botId: string, name: string): string | undefined {
    const row = this.#db
      .prepare("SELECT iv, tag, ciphertext FROM demos_vault_secrets WHERE owner_id = ? AND bot_id = ? AND name = ?")
      .get(ownerId, botId, name) as { iv: Uint8Array; tag: Uint8Array; ciphertext: Uint8Array } | undefined;
    if (!row) return undefined;
    try {
      const decipher = createDecipheriv("aes-256-gcm", this.#masterKey, Buffer.from(row.iv));
      decipher.setAuthTag(Buffer.from(row.tag));
      const plain = Buffer.concat([decipher.update(Buffer.from(row.ciphertext)), decipher.final()]);
      return plain.toString("utf8");
    } catch {
      return undefined;
    }
  }

  deleteSecret(ownerId: string, botId: string, name: string): boolean {
    const res = this.#db
      .prepare("DELETE FROM demos_vault_secrets WHERE owner_id = ? AND bot_id = ? AND name = ?")
      .run(ownerId, botId, name);
    return res.changes > 0;
  }

  getAllEnvSecrets(ownerId: string, botId: string): Record<string, string> {
    const rows = this.#db
      .prepare("SELECT name FROM demos_vault_secrets WHERE owner_id = ? AND bot_id IN (?, '__shared__')")
      .all(ownerId, botId) as { name: string }[];
    const out: Record<string, string> = {};
    for (const r of rows) {
      if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(r.name)) continue;
      const val = this.getSecret(ownerId, botId, r.name) ?? this.getSecret(ownerId, "__shared__", r.name);
      if (val !== undefined) out[r.name] = val;
    }
    return out;
  }
}

type OnOutput = NonNullable<ShellExecOptions["onOutput"]>;

function redactedOutput(onOutput: OnOutput, secrets: readonly string[]): { readonly onOutput: OnOutput; end(context: Context): void } {
  const streams = { stdout: createStreamingRedactor(secrets), stderr: createStreamingRedactor(secrets) };
  const flush = (stream: ShellOutputInfo["stream"], context: Context) => {
    const rest = redactKeptToolText(streams[stream].finish(), []);
    if (rest) onOutput(rest, context, { stream });
  };
  const end = (context: Context) => {
    flush("stdout", context);
    flush("stderr", context);
  };
  return {
    onOutput(text, context, info) {
      if (info.skipped) end(context);
      const shown = redactKeptToolText(streams[info.stream].push(text), []);
      if (shown || info.skipped) onOutput(shown, context, info);
    },
    end,
  };
}

export interface WorkspaceScope {
  readonly ownerId: string;
  readonly botId: string;
  /** The thread in which someone other than the owner asks. That work gets its own folder and none of the owner's keys. */
  readonly guestThreadId?: string;
}

const NO_COMPUTER = "This Bot has no cloud computer, so it cannot run commands. Its files, connectors and codemode still work.";
const OWNERS_COMPUTER =
  "Only this Bot's owner can have it run commands, because the cloud computer holds the work of all the owner's Bots. Its files, connectors and codemode still work.";

type CloudExec = (
  command: string | readonly string[],
  options: ShellExecOptions | undefined,
  context: Context,
  injected: Record<string, string>,
) => Promise<Result<ShellExecResult, ExecutionError>>;

const refuse =
  (reason: string): CloudExec =>
  async () =>
    err(new ExecutionError("spawn_error", reason));

const shortHash = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 12);

function cloudBotFolder(botId: string): string {
  const plain = botId.replace(/[^a-zA-Z0-9_-]/g, "_");
  return plain === botId ? plain : `${plain}-${shortHash(botId)}`;
}

function cloudFolder(botId: string, workspaceRoot = "/workspace"): string {
  return posix.join(workspaceRoot, teamBotWorkspaceDirectory(cloudBotFolder(botId)));
}

function isJunkFileName(name: string): boolean {
  return name.startsWith("._") || name === ".DS_Store" || name === ".git";
}

function isJunkWorkspacePath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, "/").replace(/^\.\//, "");
  return normalized.split("/").some((segment) => segment.length > 0 && isJunkFileName(segment));
}

function normalizeRelativeWorkspacePath(rawPath: string): string | undefined {
  const clean = rawPath
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/workspace\/bots\/[^/]+\/+/, "")
    .replace(/^\/workspace\/+/, "")
    .replace(/^(?:\.\/)+/, "");
  if (!clean || clean.includes("\0") || isAbsolute(clean)) return undefined;
  const parts = clean.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) return undefined;
  return clean;
}

function confineRemotePath(rawPath: string, botFolder: string, remoteCwd: string): string {
  if (rawPath.includes("\0")) {
    throw new FileError("permission_denied", `Outside this Bot's workspace: ${rawPath}`, rawPath);
  }
  const portable = rawPath.replace(/\\/g, "/");
  const virtualMount = posix.join("/workspace", teamBotWorkspaceDirectory(botFolder));
  let candidate = portable;
  if (portable === remoteCwd || portable.startsWith(`${remoteCwd}/`)) {
    candidate = portable.slice(remoteCwd.length).replace(/^\/+/, "");
  } else if (portable === virtualMount || portable.startsWith(`${virtualMount}/`)) {
    candidate = portable.slice(virtualMount.length).replace(/^\/+/, "");
  } else if (portable.startsWith("/") || portable.startsWith("~")) {
    throw new FileError("permission_denied", `Outside this Bot's workspace: ${rawPath}`, rawPath);
  }
  if (!candidate || candidate === ".") return remoteCwd;
  let resolved: string;
  try {
    resolved = resolveBotWorkspacePath("team", botFolder, candidate);
  } catch (error) {
    if (error instanceof WorkspacePathError) {
      throw new FileError("permission_denied", `Outside this Bot's workspace: ${rawPath}`, rawPath);
    }
    throw error;
  }
  const expectedDir = teamBotWorkspaceDirectory(botFolder);
  if (resolved !== expectedDir && !resolved.startsWith(`${expectedDir}/`)) {
    throw new FileError("permission_denied", `Outside this Bot's workspace: ${rawPath}`, rawPath);
  }
  const rel = resolved === expectedDir ? "" : resolved.slice(expectedDir.length + 1);
  return rel ? posix.join(remoteCwd, rel) : remoteCwd;
}

function collectPortableRelativeFiles(rootDir: string, skipOversizedInputs = true): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (isJunkFileName(ent.name)) continue;
      const full = join(dir, ent.name);
      const rel = relative(rootDir, full).split(sep).join("/");
      if (ent.isDirectory()) {
        if (shouldSkipPortableWorkspaceFile(rel, true)) continue;
        walk(full);
        continue;
      }
      if (!ent.isFile()) continue;
      if (shouldSkipPortableWorkspaceFile(rel, false)) continue;
      const st = statSync(full, { throwIfNoEntry: false });
      if (!st) continue;
      if (skipOversizedInputs && rel.startsWith("inputs/") && st.size > MAX_SNAPSHOT_INPUT_FILE_BYTES) {
        continue;
      }
      out.push(rel);
    }
  };
  walk(rootDir);
  out.sort();
  return out;
}

function computeSkillsSignature(localCwd: string): string {
  const skillsDir = join(localCwd, ".agents", "skills");
  if (!existsSync(skillsDir)) return "";
  const hash = createHash("sha256");
  const files = collectPortableRelativeFiles(skillsDir, false);
  if (files.length === 0) return "";
  for (const rel of files) {
    const full = join(skillsDir, rel);
    const contentHash = createHash("sha256").update(readFileSync(full)).digest("hex");
    hash.update(`${rel}\0${contentHash}\n`);
  }
  return hash.digest("hex").slice(0, 32);
}

function createTarGzBuffer(sourceDir: string, relFiles: readonly string[]): Buffer {
  const tarRes = spawnSync("tar", ["-czf", "-", "-C", sourceDir, ...relFiles], {
    maxBuffer: 128 * 1024 * 1024,
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  if (tarRes.error) {
    throw new Error(`Failed to archive workspace files from ${sourceDir}: ${tarRes.error.message}`);
  }
  if (tarRes.status !== 0 || !tarRes.stdout || tarRes.stdout.byteLength === 0) {
    const stderr = tarRes.stderr ? Buffer.from(tarRes.stderr).toString("utf8").trim() : "";
    throw new Error(`Failed to archive workspace files from ${sourceDir}: ${stderr || `tar exited ${tarRes.status}`}`);
  }
  return Buffer.from(tarRes.stdout);
}

const ONE_PATH_OPS = new Set<PropertyKey>([
  "absolutePath",
  "readTextFile",
  "openTextLineReader",
  "readTextLines",
  "readBinaryFile",
  "openBinaryReader",
  "writeFile",
  "appendFile",
  "truncateFile",
  "flushFile",
  "flushDir",
  "fileInfo",
  "listDir",
  "listFiles",
  "openFileSearch",
  "openDirReader",
  "canonicalPath",
  "exists",
  "createDir",
  "remove",
]);

function toFileError(error: unknown, path?: string): FileError {
  if (error instanceof FileError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new FileError("unknown", message, path, error instanceof Error ? error : undefined);
}

function toExecutionError(error: unknown): ExecutionError {
  if (error instanceof ExecutionError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new ExecutionError("spawn_error", message, error instanceof Error ? error : undefined);
}

function wrapRedactedEnv(inner: ExecutionEnv, getSecrets: () => Record<string, string>, exeCloudExec?: CloudExec): ExecutionEnv {
  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === "exec") {
        return async (
          command: string | readonly string[],
          options: ShellExecOptions | undefined,
          context: Context,
        ): Promise<Result<ShellExecResult, ExecutionError>> => {
          const injected = getSecrets();
          const output = options?.onOutput && redactedOutput(options.onOutput, Object.values(injected));
          const redacted: ShellExecOptions = { ...options, ...(output ? { onOutput: output.onOutput } : {}) };
          try {
            if (exeCloudExec) return await exeCloudExec(command, redacted, context, injected);
            return await target.exec(command, { ...redacted, env: { ...injected, ...(options?.env ?? {}) } }, context);
          } finally {
            output?.end(context);
          }
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

interface RemoteEnvWrapperOptions {
  readonly rawEnv: RemoteExecutionEnv;
  readonly botFolder: string;
  readonly localCwd: string;
  readonly getSecrets: () => Record<string, string>;
  readonly trackUse: <T>(work: () => Promise<T>) => Promise<T>;
  readonly prepare: () => Promise<void>;
  readonly awaitStages: () => Promise<void>;
  readonly onAbortFallback?: (reason: string) => void;
  readonly hasUnansweredCancel?: (sinceMs: number) => boolean;
  readonly abortFallbackMs?: number;
}

function wrapRemoteBotEnv(opts: RemoteEnvWrapperOptions): ExecutionEnv {
  const { rawEnv, botFolder, localCwd, getSecrets, trackUse, prepare, awaitStages } = opts;

  const mirrorLocalWrite = (remotePath: string, content: string | Uint8Array, append: boolean) => {
    const bytes = typeof content === "string" ? Buffer.from(content, "utf8") : content;
    if (bytes.byteLength > MAX_LOCAL_MIRROR_BYTES) return;
    const prefix = `${rawEnv.cwd}/`;
    if (!remotePath.startsWith(prefix)) return;
    const rel = remotePath.slice(prefix.length);
    if (!rel) return;
    try {
      const localTarget = pathInside(localCwd, rel);
      mkdirSync(dirname(localTarget), { recursive: true });
      if (append && existsSync(localTarget)) {
        writeFileSync(localTarget, Buffer.concat([readFileSync(localTarget), bytes]));
      } else {
        writeFileSync(localTarget, bytes);
      }
    } catch {}
  };

  const runFileOp = async <T>(pathArg: string | undefined, work: () => Promise<Result<T, FileError>>): Promise<Result<T, FileError>> => {
    try {
      return await trackUse(async () => {
        await prepare();
        await awaitStages();
        return await work();
      });
    } catch (error) {
      return err(toFileError(error, pathArg));
    }
  };

  const own: Partial<ExecutionEnv> = {
    async createTempDir(prefix, context) {
      return await runFileOp(".tmp", async () => {
        const safePrefix = (prefix?.replace(/[^\w-]/g, "_") || "tmp-") + randomBytes(4).toString("hex");
        const dirPath = confineRemotePath(posix.join(".tmp", safePrefix), botFolder, rawEnv.cwd);
        const created = await rawEnv.createDir(dirPath, { recursive: true }, context);
        return created.ok ? ok(dirPath) : created;
      });
    },
    async createTempFile(options, context) {
      return await runFileOp(".tmp", async () => {
        const dirName = `tmp-${randomBytes(4).toString("hex")}`;
        const fileName = `${options?.prefix ?? "tmp-"}file${options?.suffix ?? ""}`.replace(/[^\w.-]/g, "_");
        const filePath = confineRemotePath(posix.join(".tmp", dirName, fileName), botFolder, rawEnv.cwd);
        const written = await rawEnv.writeFile(filePath, "", context);
        return written.ok ? ok(filePath) : written;
      });
    },
    async watch(targets: readonly WatchTarget[], onChange, context: Context) {
      return await runFileOp(targets[0]?.path, async () => {
        const confinedTargets = targets.map((target) => ({
          ...target,
          path: confineRemotePath(target.path, botFolder, rawEnv.cwd),
        }));
        return await rawEnv.watch(confinedTargets, onChange, context);
      });
    },
    async exec(command, options, context) {
      try {
        return await trackUse(async () => {
          await prepare();
          await awaitStages();
          const confinedCwd = options?.cwd ? confineRemotePath(options.cwd, botFolder, rawEnv.cwd) : undefined;
          const injected = getSecrets();
          const output = options?.onOutput && redactedOutput(options.onOutput, Object.values(injected));
          const execOptions: ShellExecOptions = {
            ...options,
            ...(confinedCwd !== undefined ? { cwd: confinedCwd } : {}),
            env: { ...injected, ...(options?.env ?? {}) },
            ...(output ? { onOutput: output.onOutput } : {}),
          };
          const signal = context.abortSignal;
          let abortAt: number | undefined;
          let fallbackTimer: NodeJS.Timeout | undefined;
          let fallbackFired = false;
          const triggerFallback = (reason: string) => {
            if (fallbackFired) return;
            fallbackFired = true;
            opts.onAbortFallback?.(reason);
          };
          const onAbort = () => {
            if (abortAt !== undefined) return;
            abortAt = Date.now();
            if (opts.onAbortFallback) {
              fallbackTimer = setTimeout(() => {
                triggerFallback("remote exec abort timeout");
              }, opts.abortFallbackMs ?? REMOTE_EXEC_ABORT_FALLBACK_MS);
              fallbackTimer.unref();
            }
          };
          if (signal?.aborted) onAbort();
          else signal?.addEventListener("abort", onAbort, { once: true });
          try {
            const result = await rawEnv.exec(command, execOptions, context);
            if (abortAt !== undefined && !fallbackFired && opts.onAbortFallback && opts.hasUnansweredCancel?.(abortAt)) {
              triggerFallback("remote exec cancel unanswered");
            }
            return result;
          } finally {
            clearTimeout(fallbackTimer);
            signal?.removeEventListener("abort", onAbort);
            output?.end(context);
          }
        });
      } catch (error) {
        return err(toExecutionError(error));
      }
    },
  };

  return new Proxy(rawEnv, {
    get(target, prop) {
      if (Object.hasOwn(own, prop)) return Reflect.get(own, prop);
      const value = Reflect.get(target, prop, target);
      if (typeof value !== "function") return value;
      const bound = value.bind(target) as (...args: unknown[]) => Promise<Result<unknown, FileError>>;
      if (ONE_PATH_OPS.has(prop)) {
        return async (...args: unknown[]) =>
          await runFileOp(String(args[0] ?? ""), async () => {
            const confined = confineRemotePath(String(args[0] ?? ""), botFolder, rawEnv.cwd);
            const result = await bound(confined, ...args.slice(1));
            if (result.ok && (prop === "writeFile" || prop === "appendFile")) {
              mirrorLocalWrite(confined, args[1] as string | Uint8Array, prop === "appendFile");
            }
            return result;
          });
      }
      if (prop === "renameFile") {
        return async (...args: unknown[]) =>
          await runFileOp(String(args[0] ?? ""), async () => {
            const src = confineRemotePath(String(args[0] ?? ""), botFolder, rawEnv.cwd);
            const dst = confineRemotePath(String(args[1] ?? ""), botFolder, rawEnv.cwd);
            return await bound(src, dst, ...args.slice(2));
          });
      }
      return bound;
    },
  });
}

interface ActiveVmLease {
  readonly env: ExecutionEnv;
  readonly rawEnv: ExecutionEnv;
  readonly connection?: Connection;
  readonly ownedConnection?: boolean;
  expiresAt: number;
}

interface SyncedBotState {
  readonly vmName: string;
  readonly workspaceRoot: string;
  readonly skillsSig: string;
}

export class DemosVmPool {
  readonly #dataDir: string;
  readonly #vault: AgentSecretVault;
  readonly #skillsRoot: string | undefined;
  readonly #leases = new Map<string, ActiveVmLease>();
  readonly #ownerConnections = new Map<string, Connection>();
  readonly #activeTransports = new Map<string, Set<ManagedGatewayTransport>>();
  readonly #syncedWorkspaces = new Set<string>();
  readonly #syncedBotVm = new Map<string, SyncedBotState>();
  readonly #syncingBots = new Map<string, Promise<void>>();
  readonly #pendingStages = new Map<string, Promise<void>>();
  readonly #stageErrors = new Map<string, Error>();
  readonly #activeSnapshots = new Map<string, Promise<boolean>>();
  readonly #queuedSnapshotReruns = new Set<string>();
  readonly #syncFileClient = new SyncGatewayFileClient();
  readonly #computers: CloudComputers | undefined;
  readonly #sshTargetFactory: ((ownerId: string) => SshTarget | undefined) | undefined;
  readonly #remoteConnectionFactory:
    | ((botKey: string) =>
        | {
            connection: Connection;
            cwd: string;
            onAbortFallback?: (reason: string) => void;
            hasUnansweredCancel?: (sinceMs: number) => boolean;
          }
        | undefined)
    | undefined;
  readonly #localCommands: boolean;
  readonly #abortFallbackMs: number;

  constructor(opts: {
    dataDir: string;
    vault: AgentSecretVault;
    skillsRoot?: string;
    computers?: CloudComputers | undefined;
    sshTargetFactory?: (ownerId: string) => SshTarget | undefined;
    remoteConnectionFactory?: (botKey: string) =>
      | {
          connection: Connection;
          cwd: string;
          onAbortFallback?: (reason: string) => void;
          hasUnansweredCancel?: (sinceMs: number) => boolean;
        }
      | undefined;
    localCommands?: boolean;
    abortFallbackMs?: number;
  }) {
    this.#dataDir = opts.dataDir;
    this.#vault = opts.vault;
    this.#skillsRoot = opts.skillsRoot;
    this.#computers = opts.computers;
    this.#sshTargetFactory = opts.sshTargetFactory;
    this.#remoteConnectionFactory = opts.remoteConnectionFactory;
    this.#localCommands = opts.localCommands === true;
    this.#abortFallbackMs = opts.abortFallbackMs ?? REMOTE_EXEC_ABORT_FALLBACK_MS;

    if (this.#computers) {
      this.#computers.registerBeforePause(async (ownerId, vm, workspaceRoot) => {
        const botIds = new Set<string>(this.#computers?.listOwnerBotIds(ownerId) ?? []);
        for (const key of this.#syncedBotVm.keys()) {
          if (key.startsWith(`${ownerId}:`)) botIds.add(key.slice(ownerId.length + 1));
        }
        await Promise.allSettled([...botIds].map((botId) => this.#saveWorkspaceSnapshotFromVm(ownerId, botId, vm, workspaceRoot)));
      });
      this.#computers.registerOnPause((ownerId) => {
        this.#dropOwnerTransports(ownerId, "cloud computer paused");
        this.#clearOwnerBotSyncCache(ownerId);
      });
    }
  }

  isRemoteBacked(scope: WorkspaceScope): boolean {
    if (scope.guestThreadId !== undefined) return false;
    const key = `${scope.ownerId}:${scope.botId}`;
    if (this.#remoteConnectionFactory?.(key) || this.#sshTargetFactory?.(scope.ownerId)) return true;
    return this.#computers !== undefined;
  }

  snapshotArchivePath(ownerId: string, botId: string): string {
    const snapDir = join(this.#dataDir, "snapshots");
    mkdirSync(snapDir, { recursive: true });
    return join(snapDir, `${shortHash(ownerId)}-${cloudBotFolder(botId)}.tar.gz`);
  }

  botWorkspaceDir(ownerId: string, botId: string, guestThreadId?: string): string {
    const guest = guestThreadId === undefined ? "" : `-guest-${shortHash(guestThreadId)}`;
    const rel = resolveBotWorkspacePath("team", `${shortHash(ownerId)}-${botId}${guest}`, "outputs");
    const baseDir = join(this.#dataDir, "workspaces", dirname(rel));
    mkdirSync(join(baseDir, "outputs"), { recursive: true });
    mkdirSync(join(baseDir, "inputs"), { recursive: true });
    const skillsFrom = guest ? join(this.botWorkspaceDir(ownerId, botId), ".agents", "skills") : this.#skillsRoot;
    if (skillsFrom && existsSync(skillsFrom) && !this.#syncedWorkspaces.has(baseDir)) {
      const destSkills = join(baseDir, ".agents", "skills");
      mkdirSync(destSkills, { recursive: true });
      cpSync(skillsFrom, destSkills, {
        recursive: true,
        force: true,
        filter: (src) => !isJunkFileName(basename(src)),
      });
      this.#syncedWorkspaces.add(baseDir);
    }
    return baseDir;
  }

  writeCustomSkillToWorkspace(ownerId: string, botId: string, slug: string, markdown: string): void {
    const safeSlug = slug.replace(/[^a-zA-Z0-9_-]/g, "-");
    const relPath = posix.join(".agents", "skills", safeSlug, "SKILL.md");
    const localCwd = this.botWorkspaceDir(ownerId, botId);
    const target = pathInside(localCwd, relPath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, markdown, "utf8");
    this.#invalidateBotSkills(ownerId, botId);
    const guests = `${localCwd}-guest-`;
    for (const dir of this.#syncedWorkspaces) if (dir.startsWith(guests)) this.#syncedWorkspaces.delete(dir);
  }

  writeWorkspaceFile(scope: WorkspaceScope, path: string, content: string | Uint8Array): void {
    const localCwd = this.botWorkspaceDir(scope.ownerId, scope.botId, scope.guestThreadId);
    const target = pathInside(localCwd, path);
    const bytes = typeof content === "string" ? Buffer.from(content, "utf8") : new Uint8Array(content);
    const rel = relative(localCwd, target).split(sep).join("/");

    if (this.isRemoteBacked(scope)) {
      const endpoint = this.#computers?.getActiveGateway(scope.ownerId);
      const botKey = `${scope.ownerId}:${scope.botId}`;
      const synced = endpoint ? this.#syncedBotVm.get(botKey) : undefined;
      if (endpoint && synced?.vmName === endpoint.vmName) {
        const botFolder = cloudBotFolder(scope.botId);
        const remoteCwd = cloudFolder(scope.botId, endpoint.workspaceRoot);
        const remotePath = confineRemotePath(rel, botFolder, remoteCwd);
        this.#computers?.touchUse(scope.ownerId);
        this.#syncFileClient.writeFile(endpoint, remoteCwd, remotePath, path, bytes);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, bytes);
        return;
      }
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes);
      this.#enqueueRemoteStage(scope, rel, bytes);
      return;
    }

    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }

  readWorkspaceFile(scope: WorkspaceScope, path: string): Uint8Array {
    const key = this.#scopeKey(scope);
    const priorError = this.#stageErrors.get(key);
    if (priorError) {
      this.#stageErrors.delete(key);
      throw priorError;
    }
    const localCwd = this.botWorkspaceDir(scope.ownerId, scope.botId, scope.guestThreadId);

    if (this.isRemoteBacked(scope) && this.#computers) {
      const botFolder = cloudBotFolder(scope.botId);
      const endpoint = this.#computers.getActiveGateway(scope.ownerId);
      if (endpoint) {
        const remoteCwd = cloudFolder(scope.botId, endpoint.workspaceRoot);
        const remotePath = confineRemotePath(path, botFolder, remoteCwd);
        this.#computers.touchUse(scope.ownerId);
        try {
          const bytes = this.#syncFileClient.readFile(endpoint, remoteCwd, remotePath, path);
          const rel = remotePath.startsWith(`${remoteCwd}/`) ? remotePath.slice(remoteCwd.length + 1) : "";
          if (rel && bytes.byteLength <= MAX_LOCAL_MIRROR_BYTES) {
            try {
              const localTarget = pathInside(localCwd, rel);
              mkdirSync(dirname(localTarget), { recursive: true });
              writeFileSync(localTarget, bytes);
            } catch {}
          }
          return bytes;
        } catch (error) {
          if (error instanceof FileError && error.code === "not_found") {
            const rel = remotePath.startsWith(`${remoteCwd}/`) ? remotePath.slice(remoteCwd.length + 1) : "";
            if (rel) {
              try {
                rmSync(pathInside(localCwd, rel), { force: true });
              } catch {}
            }
          }
          throw error;
        }
      }

      const rel = normalizeRelativeWorkspacePath(path);
      if (rel) {
        const localTarget = pathInside(localCwd, rel);
        const snapBytes = this.#readFileFromSnapshotIfNewer(scope.ownerId, scope.botId, rel, localTarget);
        if (snapBytes !== undefined) return snapBytes;
      }
    }

    const target = pathInside(localCwd, path);
    return new Uint8Array(readFileSync(target));
  }

  async writeWorkspaceFileAsync(scope: WorkspaceScope, path: string, content: string | Uint8Array): Promise<void> {
    const localCwd = this.botWorkspaceDir(scope.ownerId, scope.botId, scope.guestThreadId);
    const target = pathInside(localCwd, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);

    if (!this.isRemoteBacked(scope)) return;

    const rel = relative(localCwd, target).split(sep).join("/");
    const bytes = typeof content === "string" ? Buffer.from(content, "utf8") : new Uint8Array(content);
    const env = this.resolveEnv(scope);
    const parentDir = posix.dirname(rel);
    if (parentDir && parentDir !== ".") {
      const dirRes = await env.createDir(parentDir, { recursive: true }, BACKGROUND_CONTEXT);
      if (!dirRes.ok) throw dirRes.error;
    }
    const writeRes = await env.writeFile(rel, bytes, BACKGROUND_CONTEXT);
    if (!writeRes.ok) throw writeRes.error;
  }

  async readWorkspaceFileAsync(scope: WorkspaceScope, path: string): Promise<Uint8Array> {
    const localCwd = this.botWorkspaceDir(scope.ownerId, scope.botId, scope.guestThreadId);
    if (!this.isRemoteBacked(scope)) {
      const target = pathInside(localCwd, path);
      return new Uint8Array(readFileSync(target));
    }

    const key = this.#scopeKey(scope);
    await this.#awaitPendingStages(key);
    const env = this.resolveEnv(scope);
    const readRes = await env.readBinaryFile(path, BACKGROUND_CONTEXT);
    if (!readRes.ok) throw readRes.error;

    const normalizedRel = normalizeRelativeWorkspacePath(path);
    if (normalizedRel && readRes.value.byteLength <= MAX_LOCAL_MIRROR_BYTES) {
      try {
        const localTarget = pathInside(localCwd, normalizedRel);
        mkdirSync(dirname(localTarget), { recursive: true });
        writeFileSync(localTarget, readRes.value);
      } catch {}
    }
    return readRes.value;
  }

  async stageFileToWorkspace(ownerId: string, botId: string, relativePath: string, bytes: Uint8Array): Promise<string> {
    const cleanRel = normalizeRelativeWorkspacePath(relativePath);
    if (!cleanRel) throw new Error(`Invalid workspace relative path: ${relativePath}`);
    await this.writeWorkspaceFileAsync({ ownerId, botId }, cleanRel, bytes);
    return cleanRel;
  }

  stageArtifactFromPath(scope: WorkspaceScope, relativePath: string, sourcePath: string, sizeBytes?: number): void {
    const localCwd = this.botWorkspaceDir(scope.ownerId, scope.botId, scope.guestThreadId);
    const target = pathInside(localCwd, relativePath);
    mkdirSync(dirname(target), { recursive: true });
    if (!existsSync(target)) {
      try {
        linkSync(sourcePath, target);
      } catch {
        copyFileSync(sourcePath, target);
      }
    }
    if (!this.isRemoteBacked(scope)) return;
    const rel = relative(localCwd, target).split(sep).join("/");
    const actualSize = sizeBytes ?? statSync(sourcePath).size;
    if (actualSize <= MAX_LOCAL_MIRROR_BYTES) {
      const bytes = new Uint8Array(readFileSync(sourcePath));
      const endpoint = this.#computers?.getActiveGateway(scope.ownerId);
      const botKey = `${scope.ownerId}:${scope.botId}`;
      const synced = endpoint ? this.#syncedBotVm.get(botKey) : undefined;
      if (endpoint && synced?.vmName === endpoint.vmName) {
        const botFolder = cloudBotFolder(scope.botId);
        const remoteCwd = cloudFolder(scope.botId, endpoint.workspaceRoot);
        const remotePath = confineRemotePath(rel, botFolder, remoteCwd);
        this.#computers?.touchUse(scope.ownerId);
        this.#syncFileClient.writeFile(endpoint, remoteCwd, remotePath, relativePath, bytes);
        return;
      }
      this.#enqueueRemoteStage(scope, rel, bytes);
      return;
    }
    this.#enqueueRemoteStreamStage(scope, rel, sourcePath);
  }

  async flushWorkspaceWrites(scope?: WorkspaceScope): Promise<void> {
    if (scope) {
      await this.#awaitPendingStages(this.#scopeKey(scope));
      return;
    }
    const keys = new Set<string>([...this.#pendingStages.keys(), ...this.#stageErrors.keys()]);
    let firstError: Error | undefined;
    for (const key of keys) {
      try {
        await this.#awaitPendingStages(key);
      } catch (error) {
        firstError ??= error instanceof Error ? error : new Error(String(error));
      }
    }
    if (firstError) throw firstError;
  }

  shouldSkipSnapshotPath(relativePath: string, isDirectory = false): boolean {
    const normalized = relativePath.replace(/\\/g, "/").replace(/^\.\//, "");
    if (!normalized) return false;
    if (isJunkWorkspacePath(normalized)) return true;
    return shouldSkipPortableWorkspaceFile(normalized, isDirectory);
  }

  resolveEnv(scope: WorkspaceScope): ExecutionEnv {
    const guest = scope.guestThreadId;
    const key = this.#scopeKey(scope);
    const now = Date.now();
    const current = this.#leases.get(key);
    if (current && current.expiresAt > now) {
      current.expiresAt = now + EXECUTION_LEASE_MS;
      return current.env;
    }

    const getSecrets = () => (guest === undefined ? this.#vault.getAllEnvSecrets(scope.ownerId, scope.botId) : {});
    const localCwd = this.botWorkspaceDir(scope.ownerId, scope.botId, guest);
    const botFolder = cloudBotFolder(scope.botId);
    const remoteCwd = cloudFolder(scope.botId);

    if (guest === undefined) {
      const customRemote = this.#remoteConnectionFactory?.(key);
      if (customRemote) {
        const rawEnv = new RemoteExecutionEnv({
          connection: customRemote.connection,
          id: `pi-env:${key}`,
          cwd: customRemote.cwd,
        });
        const wrapped = wrapRemoteBotEnv({
          rawEnv,
          botFolder,
          localCwd,
          getSecrets,
          trackUse: (work) => work(),
          prepare: async () => undefined,
          awaitStages: () => this.#awaitPendingStages(key),
          ...(customRemote.onAbortFallback ? { onAbortFallback: customRemote.onAbortFallback } : {}),
          ...(customRemote.hasUnansweredCancel ? { hasUnansweredCancel: customRemote.hasUnansweredCancel } : {}),
          abortFallbackMs: this.#abortFallbackMs,
        });
        this.#leases.set(key, { env: wrapped, rawEnv, connection: customRemote.connection, expiresAt: now + EXECUTION_LEASE_MS });
        return wrapped;
      }

      const sshTarget = this.#sshTargetFactory?.(scope.ownerId);
      if (sshTarget) {
        const lazy = sshConnection(sshTarget);
        const rawEnv = new RemoteExecutionEnv({
          connection: lazy.connection,
          id: `pi-env:${key}`,
          cwd: remoteCwd,
        });
        const wrapped = wrapRemoteBotEnv({
          rawEnv,
          botFolder,
          localCwd,
          getSecrets,
          trackUse: (work) => work(),
          prepare: async () => undefined,
          awaitStages: () => this.#awaitPendingStages(key),
          onAbortFallback: () => {
            this.#leases.delete(key);
            void lazy.connection.close();
          },
          abortFallbackMs: this.#abortFallbackMs,
        });
        this.#leases.set(key, {
          env: wrapped,
          rawEnv,
          connection: lazy.connection,
          ownedConnection: true,
          expiresAt: now + EXECUTION_LEASE_MS,
        });
        return wrapped;
      }

      const computers = this.#computers;
      if (computers) {
        const connection = this.#getOrCreateOwnerConnection(scope.ownerId, computers);
        const rawEnv = new RemoteExecutionEnv({
          connection,
          id: `pi-env:${key}`,
          cwd: remoteCwd,
        });
        const wrapped = wrapRemoteBotEnv({
          rawEnv,
          botFolder,
          localCwd,
          getSecrets,
          trackUse: (work) => computers.trackUse(scope.ownerId, work),
          prepare: () => this.#prepareCloudBotEnv(computers, scope, localCwd, rawEnv),
          awaitStages: () => this.#awaitPendingStages(key),
          onAbortFallback: (reason) => this.#dropOwnerTransports(scope.ownerId, reason),
          hasUnansweredCancel: (sinceMs) => this.#hasOwnerUnansweredCancel(scope.ownerId, sinceMs),
          abortFallbackMs: this.#abortFallbackMs,
        });
        this.#leases.set(key, { env: wrapped, rawEnv, connection, expiresAt: now + EXECUTION_LEASE_MS });
        return wrapped;
      }
    }

    const baseLocalEnv = confineFiles(new NodeExecutionEnv({ cwd: localCwd }), { root: localCwd, mountedAt: remoteCwd });
    const exeCloudExec: CloudExec | undefined =
      this.#computers && guest !== undefined ? refuse(OWNERS_COMPUTER) : this.#localCommands ? undefined : refuse(NO_COMPUTER);

    const wrapped = wrapRedactedEnv(baseLocalEnv, getSecrets, exeCloudExec);
    this.#leases.set(key, { env: wrapped, rawEnv: baseLocalEnv, expiresAt: now + EXECUTION_LEASE_MS });
    return wrapped;
  }

  async saveWorkspaceSnapshot(ownerId: string, botId: string): Promise<boolean> {
    const key = `${ownerId}:${botId}`;
    const existingRun = this.#activeSnapshots.get(key);
    if (existingRun) {
      this.#queuedSnapshotReruns.add(key);
      return existingRun;
    }

    const task = (async (): Promise<boolean> => {
      if (this.#computers) {
        return await this.#computers.trackUse(ownerId, async () => {
          const endpoint = await this.#computers?.openGateway(ownerId);
          if (!endpoint) throw new Error("Cloud computers are not configured.");
          return await this.#saveWorkspaceSnapshotFromVm(ownerId, botId, endpoint.vm, endpoint.workspaceRoot);
        });
      }

      const snapPath = this.snapshotArchivePath(ownerId, botId);
      const tmpPath = `${snapPath}.${randomBytes(4).toString("hex")}.tmp`;
      try {
        const customRemote = this.#remoteConnectionFactory?.(key);
        const sourceDir = customRemote ? customRemote.cwd : this.botWorkspaceDir(ownerId, botId);
        const portableFiles = collectPortableRelativeFiles(sourceDir, true);
        if (portableFiles.length === 0) return false;
        const archive = createTarGzBuffer(sourceDir, portableFiles);
        writeFileSync(tmpPath, archive, { mode: 0o600 });
        renameSync(tmpPath, snapPath);
        return true;
      } catch (error) {
        rmSync(tmpPath, { force: true });
        throw error;
      }
    })();

    this.#activeSnapshots.set(key, task);
    try {
      return await task;
    } finally {
      this.#activeSnapshots.delete(key);
      if (this.#queuedSnapshotReruns.delete(key)) {
        this.scheduleWorkspaceSnapshot(ownerId, botId);
      }
    }
  }

  scheduleWorkspaceSnapshot(ownerId: string, botId: string, onError?: (error: unknown) => void): void {
    void this.saveWorkspaceSnapshot(ownerId, botId).catch((error: unknown) => {
      if (onError) onError(error);
    });
  }

  restoreWorkspaceSnapshotToLocal(ownerId: string, botId: string, targetDir?: string): boolean {
    const snapPath = this.snapshotArchivePath(ownerId, botId);
    if (!existsSync(snapPath)) return false;
    const dest = targetDir ?? this.botWorkspaceDir(ownerId, botId);
    mkdirSync(dest, { recursive: true });
    const res = spawnSync("tar", ["-xzf", snapPath, "-C", dest], {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
    if (res.status !== 0) {
      const stderr = res.stderr ? Buffer.from(res.stderr).toString("utf8").trim() : "";
      throw new Error(`Failed to extract workspace snapshot ${snapPath}: ${stderr || `tar exited ${res.status}`}`);
    }
    return true;
  }

  async close(): Promise<void> {
    await Promise.allSettled([...this.#pendingStages.values()]);
    await Promise.allSettled([...this.#activeSnapshots.values()]);
    await this.#computers?.close();

    const conns = new Set<Connection>(this.#ownerConnections.values());
    for (const lease of this.#leases.values()) {
      if (lease.ownedConnection && lease.connection) conns.add(lease.connection);
    }
    await Promise.allSettled([...conns].map((connection) => connection.close()));
    await this.#syncFileClient.close();
    this.#ownerConnections.clear();
    this.#activeTransports.clear();
    this.#syncedBotVm.clear();
    this.#leases.clear();
  }

  #scopeKey(scope: WorkspaceScope): string {
    return `${scope.ownerId}:${scope.botId}${scope.guestThreadId === undefined ? "" : `:guest:${scope.guestThreadId}`}`;
  }

  #invalidateBotSkills(ownerId: string, botId: string): void {
    this.#syncedBotVm.delete(`${ownerId}:${botId}`);
    this.#computers?.markWorkspaceSkillsDirty(ownerId, botId);
  }

  #clearOwnerBotSyncCache(ownerId: string): void {
    const prefix = `${ownerId}:`;
    for (const key of this.#syncedBotVm.keys()) {
      if (key.startsWith(prefix)) this.#syncedBotVm.delete(key);
    }
  }

  #dropOwnerTransports(ownerId: string, reason: string): void {
    const set = this.#activeTransports.get(ownerId);
    if (!set) return;
    for (const managed of [...set]) {
      managed.drop(reason);
    }
    set.clear();
  }

  #hasOwnerUnansweredCancel(ownerId: string, sinceMs: number): boolean {
    const set = this.#activeTransports.get(ownerId);
    if (!set || set.size === 0) return false;
    for (const managed of set) {
      if (managed.hasUnansweredCancel(sinceMs)) return true;
    }
    return false;
  }

  #getOrCreateOwnerConnection(ownerId: string, computers: CloudComputers): Connection {
    const existing = this.#ownerConnections.get(ownerId);
    if (existing) return existing;

    const connection = new Connection({
      transport: async (token, events, signal) => {
        const connectOnce = async (forceRefresh: boolean) => {
          const endpoint = await computers.openGateway(ownerId, { forceRefresh });
          const managed = await openPiEnvWebSocketTransport({
            baseUrl: endpoint.baseUrl,
            vmToken: endpoint.vmToken,
            gateSecret: endpoint.gateSecret,
            token,
            events,
            signal,
            onEnded: (reason) => {
              this.#activeTransports.get(ownerId)?.delete(managed);
              if (reason !== "cloud computer paused") {
                computers.invalidate(ownerId);
                this.#clearOwnerBotSyncCache(ownerId);
              }
            },
          });
          let set = this.#activeTransports.get(ownerId);
          if (!set) {
            set = new Set();
            this.#activeTransports.set(ownerId, set);
          }
          set.add(managed);
          return managed.transport;
        };

        try {
          return await connectOnce(false);
        } catch (firstError) {
          if (signal.aborted) throw firstError;
          computers.invalidate(ownerId);
          this.#clearOwnerBotSyncCache(ownerId);
          return await connectOnce(true);
        }
      },
    });
    this.#ownerConnections.set(ownerId, connection);
    return connection;
  }

  async #prepareCloudBotEnv(computers: CloudComputers, scope: WorkspaceScope, localCwd: string, rawEnv: RemoteExecutionEnv): Promise<void> {
    const endpoint = await computers.openGateway(scope.ownerId);
    const actualRemoteCwd = cloudFolder(scope.botId, endpoint.workspaceRoot);
    rawEnv.cwd = actualRemoteCwd;

    const botKey = `${scope.ownerId}:${scope.botId}`;
    const cached = this.#syncedBotVm.get(botKey);
    if (cached && cached.vmName === endpoint.vmName && cached.workspaceRoot === endpoint.workspaceRoot) {
      return;
    }

    const inflight = this.#syncingBots.get(botKey);
    if (inflight) {
      await inflight;
      return;
    }

    const syncWork = this.#syncRemoteBotWorkspace(computers, scope, localCwd, actualRemoteCwd, endpoint);
    this.#syncingBots.set(botKey, syncWork);
    try {
      await syncWork;
    } finally {
      if (this.#syncingBots.get(botKey) === syncWork) {
        this.#syncingBots.delete(botKey);
      }
    }
  }

  async #syncRemoteBotWorkspace(
    computers: CloudComputers,
    scope: WorkspaceScope,
    localCwd: string,
    remoteCwd: string,
    endpoint: CloudGatewayEndpoint,
  ): Promise<void> {
    const mkdirRes = await endpoint.vm.ssh(
      `mkdir -p ${shellQuote(remoteCwd)}/outputs ${shellQuote(remoteCwd)}/inputs ${shellQuote(remoteCwd)}/.agents/skills`,
    );
    if (mkdirRes.exitCode !== 0) {
      throw new Error(
        `Failed to prepare remote bot workspace ${remoteCwd} on ${endpoint.vmName}: ${mkdirRes.stderr || mkdirRes.stdout || `exit ${mkdirRes.exitCode}`}`,
      );
    }

    const persisted = computers.getWorkspaceState(scope.ownerId, scope.botId);
    const shouldRestore = needsWorkspaceRestore(
      {
        providerRef: persisted?.vmName ?? null,
        kind: "exe",
        restorePending: persisted?.restorePending === true,
      },
      {
        id: `${scope.ownerId}:${scope.botId}`,
        botId: scope.botId,
        kind: "exe",
        providerRef: endpoint.vmName,
        fresh: endpoint.fresh,
      },
      endpoint.reclaimed,
    );

    const currentSkillsSig = computeSkillsSignature(localCwd);

    if (shouldRestore) {
      const snapPath = this.snapshotArchivePath(scope.ownerId, scope.botId);
      if (existsSync(snapPath)) {
        const remoteSnap = `/tmp/.demos-restore-${randomBytes(6).toString("hex")}.tar.gz`;
        await endpoint.vm.writeFile(remoteSnap, readFileSync(snapPath));
        const extractRes = await endpoint.vm.ssh(
          `tar -xzf ${shellQuote(remoteSnap)} -C ${shellQuote(remoteCwd)} && rm -f ${shellQuote(remoteSnap)}`,
        );
        if (extractRes.exitCode !== 0) {
          throw new Error(
            `Failed to restore workspace snapshot into ${remoteCwd} on ${endpoint.vmName}: ${extractRes.stderr || extractRes.stdout}`,
          );
        }
      } else {
        const seedFiles = collectPortableRelativeFiles(localCwd, true).filter((rel) => !rel.startsWith(".agents/skills/"));
        if (seedFiles.length > 0) {
          await this.#uploadTarFilesToVm(endpoint.vm, localCwd, remoteCwd, seedFiles);
        }
      }
    }

    if (shouldRestore || persisted?.skillsSig !== currentSkillsSig) {
      const skillsDir = join(localCwd, ".agents", "skills");
      const remoteSkillsDir = posix.join(remoteCwd, ".agents", "skills");
      if (existsSync(skillsDir)) {
        const skillFiles = collectPortableRelativeFiles(skillsDir, false);
        if (skillFiles.length > 0) {
          await this.#uploadTarFilesToVm(endpoint.vm, skillsDir, remoteSkillsDir, skillFiles, { cleanTarget: true });
        }
      }
    }

    computers.saveWorkspaceState({
      ownerId: scope.ownerId,
      botId: scope.botId,
      vmName: endpoint.vmName,
      skillsSig: currentSkillsSig,
      restorePending: false,
    });
    this.#syncedBotVm.set(`${scope.ownerId}:${scope.botId}`, {
      vmName: endpoint.vmName,
      workspaceRoot: endpoint.workspaceRoot,
      skillsSig: currentSkillsSig,
    });
  }

  async #uploadTarFilesToVm(
    vm: VM,
    localDir: string,
    remoteDir: string,
    relFiles: readonly string[],
    options?: { readonly cleanTarget?: boolean },
  ): Promise<void> {
    if (relFiles.length === 0) return;
    const tarBytes = createTarGzBuffer(localDir, relFiles);
    const remoteTmp = `/tmp/.demos-sync-${randomBytes(6).toString("hex")}.tar.gz`;
    await vm.writeFile(remoteTmp, tarBytes);
    const prep = options?.cleanTarget
      ? `rm -rf ${shellQuote(remoteDir)} && mkdir -p ${shellQuote(remoteDir)}`
      : `mkdir -p ${shellQuote(remoteDir)}`;
    const extractRes = await vm.ssh(
      `${prep} && tar -xzf ${shellQuote(remoteTmp)} -C ${shellQuote(remoteDir)} && rm -f ${shellQuote(remoteTmp)}`,
    );
    if (extractRes.exitCode !== 0) {
      throw new Error(`Failed to extract synced files to ${remoteDir} on ${vm.name}: ${extractRes.stderr || extractRes.stdout}`);
    }
  }

  #enqueueRemoteStage(scope: WorkspaceScope, relativePath: string, bytes: Uint8Array): void {
    const key = this.#scopeKey(scope);
    const prev = this.#pendingStages.get(key) ?? Promise.resolve();
    const runStage = async () => {
      this.resolveEnv(scope);
      const lease = this.#leases.get(key);
      if (!lease || !(lease.rawEnv instanceof RemoteExecutionEnv)) {
        throw new Error(`Remote execution environment is unavailable for ${key}.`);
      }
      const rawEnv = lease.rawEnv;
      const botFolder = cloudBotFolder(scope.botId);
      const executeWrite = async () => {
        if (this.#computers) {
          const localCwd = this.botWorkspaceDir(scope.ownerId, scope.botId);
          await this.#prepareCloudBotEnv(this.#computers, scope, localCwd, rawEnv);
        }
        const remotePath = confineRemotePath(relativePath, botFolder, rawEnv.cwd);
        const parentDir = posix.dirname(remotePath);
        if (parentDir && parentDir !== rawEnv.cwd) {
          const dirRes = await rawEnv.createDir(parentDir, { recursive: true }, BACKGROUND_CONTEXT);
          if (!dirRes.ok) throw dirRes.error;
        }
        const writeRes = await rawEnv.writeFile(remotePath, bytes, BACKGROUND_CONTEXT);
        if (!writeRes.ok) throw writeRes.error;
      };
      if (this.#computers) {
        await this.#computers.trackUse(scope.ownerId, executeWrite);
      } else {
        await executeWrite();
      }
    };
    const run = prev.then(runStage, runStage);

    const tracked = run.catch((error: unknown) => {
      const normalized = error instanceof Error ? error : new Error(String(error));
      if (!this.#stageErrors.has(key)) this.#stageErrors.set(key, normalized);
    });
    const finalized = tracked.finally(() => {
      if (this.#pendingStages.get(key) === finalized) {
        this.#pendingStages.delete(key);
      }
    });
    this.#pendingStages.set(key, finalized);
  }

  #enqueueRemoteStreamStage(scope: WorkspaceScope, relativePath: string, sourcePath: string): void {
    const key = this.#scopeKey(scope);
    const prev = this.#pendingStages.get(key) ?? Promise.resolve();
    const runStage = async () => {
      this.resolveEnv(scope);
      const lease = this.#leases.get(key);
      if (!lease || !(lease.rawEnv instanceof RemoteExecutionEnv)) {
        throw new Error(`Remote execution environment is unavailable for ${key}.`);
      }
      const rawEnv = lease.rawEnv;
      const botFolder = cloudBotFolder(scope.botId);
      const executeWrite = async () => {
        if (this.#computers) {
          const localCwd = this.botWorkspaceDir(scope.ownerId, scope.botId);
          await this.#prepareCloudBotEnv(this.#computers, scope, localCwd, rawEnv);
        }
        const remotePath = confineRemotePath(relativePath, botFolder, rawEnv.cwd);
        const parentDir = posix.dirname(remotePath);
        if (parentDir && parentDir !== rawEnv.cwd) {
          const dirRes = await rawEnv.createDir(parentDir, { recursive: true }, BACKGROUND_CONTEXT);
          if (!dirRes.ok) throw dirRes.error;
        }
        let first = true;
        for await (const rawChunk of createReadStream(sourcePath, { highWaterMark: 2 * 1024 * 1024 })) {
          const chunk = typeof rawChunk === "string" ? Buffer.from(rawChunk, "utf8") : new Uint8Array(rawChunk);
          const res = first
            ? await rawEnv.writeFile(remotePath, chunk, BACKGROUND_CONTEXT)
            : await rawEnv.appendFile(remotePath, chunk, BACKGROUND_CONTEXT);
          if (!res.ok) throw res.error;
          first = false;
        }
        if (first) {
          const res = await rawEnv.writeFile(remotePath, new Uint8Array(0), BACKGROUND_CONTEXT);
          if (!res.ok) throw res.error;
        }
      };
      if (this.#computers) {
        await this.#computers.trackUse(scope.ownerId, executeWrite);
      } else {
        await executeWrite();
      }
    };
    const run = prev.then(runStage, runStage);
    const tracked = run.catch((error: unknown) => {
      const normalized = error instanceof Error ? error : new Error(String(error));
      if (!this.#stageErrors.has(key)) this.#stageErrors.set(key, normalized);
    });
    const finalized = tracked.finally(() => {
      if (this.#pendingStages.get(key) === finalized) {
        this.#pendingStages.delete(key);
      }
    });
    this.#pendingStages.set(key, finalized);
  }

  async #awaitPendingStages(key: string): Promise<void> {
    const pending = this.#pendingStages.get(key);
    if (pending) await pending;
    const failed = this.#stageErrors.get(key);
    if (failed) {
      this.#stageErrors.delete(key);
      throw failed;
    }
  }

  #readFileFromSnapshotIfNewer(ownerId: string, botId: string, relPath: string, localTarget: string): Uint8Array | undefined {
    const snapPath = this.snapshotArchivePath(ownerId, botId);
    const snapStat = statSync(snapPath, { throwIfNoEntry: false });
    if (!snapStat) return undefined;
    const localStat = statSync(localTarget, { throwIfNoEntry: false });
    if (localStat && localStat.mtimeMs > snapStat.mtimeMs) return undefined;
    for (const candidate of [`./${relPath}`, relPath]) {
      const extracted = spawnSync("tar", ["-xOf", snapPath, candidate], {
        maxBuffer: 128 * 1024 * 1024,
      });
      if (extracted.status === 0 && extracted.stdout) {
        return new Uint8Array(extracted.stdout);
      }
    }
    return undefined;
  }

  async #saveWorkspaceSnapshotFromVm(ownerId: string, botId: string, vm: VM, workspaceRoot: string): Promise<boolean> {
    const snapPath = this.snapshotArchivePath(ownerId, botId);
    const tmpPath = `${snapPath}.${randomBytes(4).toString("hex")}.tmp`;
    const remoteCwd = cloudFolder(botId, workspaceRoot);

    const snapCmd =
      `cd ${shellQuote(remoteCwd)} 2>/dev/null || exit 2; ` +
      `tmp="/tmp/.demos-snap-$$"; ` +
      `find . -type f ` +
      `! -path './.git/*' ! -path '*/.git/*' ` +
      `! -path '*/.cache/*' ! -path '*/.npm/*' ! -path '*/.pnpm-store/*' ! -path '*/.local/share/pnpm/store/*' ` +
      `! -path '*/node_modules/*' ! -path '*/.venv/*' ! -path '*/__pycache__/*' ` +
      `! -path '*/.next/*' ! -path '*/.turbo/*' ! -path '*/.yarn/cache/*' ! -path './go/pkg/mod/*' ` +
      `! -path './.browser-profiles/*' ` +
      `! -name '._*' ! -name '.DS_Store' ! -name '*.log' ! -name 'core' ! -name 'core.[0-9]*' ` +
      `! \\( -path './inputs/*' -size +${MAX_SNAPSHOT_INPUT_FILE_BYTES}c \\) ` +
      `-print0 > "$tmp" || { rm -f "$tmp"; exit 1; }; ` +
      `if [ -s "$tmp" ]; then printf 'T'; COPYFILE_DISABLE=1 tar --null -czf - -T "$tmp"; else printf 'N'; fi; ` +
      `rc=$?; rm -f "$tmp"; exit $rc`;

    try {
      const pulled = await vm.ssh(snapCmd, { maxOutputBytes: 256 * 1024 * 1024 });
      if (pulled.exitCode === 2) return false;
      if (pulled.exitCode !== 0) {
        throw new Error(
          `Failed to capture portable snapshot of ${remoteCwd} on ${vm.name}: ${pulled.stderr || pulled.stdout || `exit ${pulled.exitCode}`}`,
        );
      }
      const stdoutBytes = pulled.stdoutBytes ?? Buffer.from(pulled.stdout ?? "", "utf8");
      if (stdoutBytes.byteLength === 0) {
        throw new Error(`Empty snapshot stream from ${remoteCwd} on ${vm.name}`);
      }
      if (stdoutBytes[0] === 0x4e) {
        return false;
      }
      if (stdoutBytes[0] !== 0x54 || stdoutBytes.byteLength <= 1) {
        throw new Error(`Corrupt snapshot stream header from ${remoteCwd} on ${vm.name}`);
      }
      writeFileSync(tmpPath, stdoutBytes.subarray(1), { mode: 0o600 });
      renameSync(tmpPath, snapPath);
      const current = this.#computers?.getWorkspaceState(ownerId, botId);
      this.#computers?.saveWorkspaceState({
        ownerId,
        botId,
        vmName: vm.name,
        skillsSig: current?.skillsSig ?? "",
        restorePending: current?.restorePending ?? false,
        snapshotAt: Date.now(),
      });
      return true;
    } catch (error) {
      rmSync(tmpPath, { force: true });
      throw error;
    }
  }
}
