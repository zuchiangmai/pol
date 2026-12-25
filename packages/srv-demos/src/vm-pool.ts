import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Context } from "@earendil-works/chord/context";
import {
  type ExecutionEnv,
  ExecutionError,
  ok,
  type Result,
  type ShellExecOptions,
  type ShellExecResult,
  type ShellOutputInfo,
} from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { RemoteExecutionEnv, type SshTarget, sshConnection } from "@earendil-works/pi-env";
import { exedev, quote as shellQuote, type VM } from "@exedev/sdk";
import { EXECUTION_LEASE_MS, resolveBotWorkspacePath, shouldSkipPortableWorkspaceFile } from "rakazo-computer";
import { createStreamingRedactor, redactKeptToolText } from "rakazo-context";
import { confineFiles, pathInside } from "./workspace-files.ts";

export class AgentSecretVault {
  readonly #db: DatabaseSync;
  readonly #masterKey: Buffer;

  constructor(db: DatabaseSync, dataDir: string) {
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

interface ActiveVmLease {
  readonly env: ExecutionEnv;
  expiresAt: number;
}

function wrapRedactedEnv(
  inner: ExecutionEnv,
  getSecrets: () => Record<string, string>,
  exeCloudExec?: (
    command: string | readonly string[],
    options: ShellExecOptions | undefined,
    context: Context,
    injected: Record<string, string>,
  ) => Promise<Result<ShellExecResult, ExecutionError>>,
): ExecutionEnv {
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

export class DemosVmPool {
  readonly #dataDir: string;
  readonly #vault: AgentSecretVault;
  readonly #skillsRoot: string | undefined;
  readonly #leases = new Map<string, ActiveVmLease>();
  readonly #syncedWorkspaces = new Set<string>();
  readonly #exeVms = new Map<string, Promise<VM>>();
  readonly #exeToken: string | undefined;
  readonly #exePool: string;
  readonly #exeBaseVm: string | undefined;
  readonly #sshTargetFactory: ((botKey: string) => SshTarget | undefined) | undefined;
  readonly #localCommands: boolean;

  constructor(opts: {
    dataDir: string;
    vault: AgentSecretVault;
    skillsRoot?: string;
    exeToken?: string;
    exePool?: string;
    exeBaseVm?: string;
    sshTargetFactory?: (botKey: string) => SshTarget | undefined;
    localCommands?: boolean;
  }) {
    this.#dataDir = opts.dataDir;
    this.#vault = opts.vault;
    this.#skillsRoot = opts.skillsRoot;
    this.#exeToken = opts.exeToken?.trim() || undefined;
    this.#exePool = opts.exePool?.trim() || "demospol";
    this.#exeBaseVm = opts.exeBaseVm?.trim() || undefined;
    this.#sshTargetFactory = opts.sshTargetFactory;
    this.#localCommands = opts.localCommands === true;
  }

  botWorkspaceDir(ownerId: string, botId: string, guestThreadId?: string): string {
    const short = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);
    const guest = guestThreadId === undefined ? "" : `-guest-${short(guestThreadId)}`;
    const rel = resolveBotWorkspacePath("team", `${short(ownerId)}-${botId}${guest}`, "outputs");
    const baseDir = join(this.#dataDir, "workspaces", dirname(rel));
    mkdirSync(join(baseDir, "outputs"), { recursive: true });
    mkdirSync(join(baseDir, "inputs"), { recursive: true });
    const skillsFrom = guest ? join(this.botWorkspaceDir(ownerId, botId), ".agents", "skills") : this.#skillsRoot;
    if (skillsFrom && existsSync(skillsFrom) && !this.#syncedWorkspaces.has(baseDir)) {
      const destSkills = join(baseDir, ".agents", "skills");
      mkdirSync(destSkills, { recursive: true });
      cpSync(skillsFrom, destSkills, { recursive: true, force: true });
      this.#syncedWorkspaces.add(baseDir);
    }
    return baseDir;
  }

  writeCustomSkillToWorkspace(ownerId: string, botId: string, slug: string, markdown: string): void {
    const safeSlug = slug.replace(/[^a-zA-Z0-9_-]/g, "-");
    this.writeWorkspaceFile({ ownerId, botId }, join(".agents", "skills", safeSlug, "SKILL.md"), markdown);
    const guests = `${this.botWorkspaceDir(ownerId, botId)}-guest-`;
    for (const dir of this.#syncedWorkspaces) if (dir.startsWith(guests)) this.#syncedWorkspaces.delete(dir);
  }

  writeWorkspaceFile(scope: WorkspaceScope, path: string, content: string | Uint8Array): void {
    const target = pathInside(this.botWorkspaceDir(scope.ownerId, scope.botId, scope.guestThreadId), path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }

  shouldSkipSnapshotPath(relativePath: string): boolean {
    return shouldSkipPortableWorkspaceFile(relativePath);
  }

  #ensureExeVm(key: string, remoteCwd: string): Promise<VM> {
    const existing = this.#exeVms.get(key);
    if (existing) return existing;
    const created = (async () => {
      const client = exedev(this.#exeToken ? { token: this.#exeToken } : {});
      const place = { pool: this.#exePool, egress: "all" } as const;
      const vm = await (this.#exeBaseVm ? client.vm(this.#exeBaseVm).cp(place) : client.new({ ...place, "no-email": true }));
      await vm.ssh(
        `if [ ! -d /workspace ]; then (mkdir -p /workspace 2>/dev/null || (sudo -n mkdir -p /workspace && sudo -n chown $(id -u):$(id -g) /workspace)); fi && mkdir -p ${shellQuote(remoteCwd)}/outputs ${shellQuote(remoteCwd)}/inputs`,
      );
      return vm;
    })();
    created.catch(() => this.#exeVms.delete(key));
    this.#exeVms.set(key, created);
    return created;
  }

  resolveEnv(scope: WorkspaceScope): ExecutionEnv {
    const guest = scope.guestThreadId;
    const key = `${scope.ownerId}:${scope.botId}${guest === undefined ? "" : `:guest:${guest}`}`;
    const now = Date.now();
    const current = this.#leases.get(key);
    if (current && current.expiresAt > now) {
      current.expiresAt = now + EXECUTION_LEASE_MS;
      return current.env;
    }
    const getSecrets = () => (guest === undefined ? this.#vault.getAllEnvSecrets(scope.ownerId, scope.botId) : {});
    const sshTarget = this.#sshTargetFactory?.(key);
    const localCwd = this.botWorkspaceDir(scope.ownerId, scope.botId, guest);
    const safeBot = scope.botId.replace(/[^a-zA-Z0-9_-]/g, "_");
    const remoteCwd = posix.join("/workspace/bots", safeBot);

    if (sshTarget) {
      const lazy = sshConnection(sshTarget);
      const rawEnv = new RemoteExecutionEnv({
        connection: lazy.connection,
        id: `pi-env:${key}`,
        cwd: remoteCwd,
      });
      const wrapped = wrapRedactedEnv(rawEnv, getSecrets);
      this.#leases.set(key, { env: wrapped, expiresAt: now + EXECUTION_LEASE_MS });
      return wrapped;
    }

    const baseLocalEnv = confineFiles(new NodeExecutionEnv({ cwd: localCwd }), { root: localCwd, mountedAt: remoteCwd });
    const noComputer = async (): Promise<Result<ShellExecResult, ExecutionError>> => ({
      ok: false,
      error: new ExecutionError("spawn_error", NO_COMPUTER),
    });
    const exeCloudExec = this.#exeToken
      ? async (
          command: string | readonly string[],
          options: ShellExecOptions | undefined,
          context: Context,
          injected: Record<string, string>,
        ): Promise<Result<ShellExecResult, ExecutionError>> => {
          try {
            const vm = await this.#ensureExeVm(key, remoteCwd);
            await vm.upload(localCwd, remoteCwd).catch(() => undefined);
            const envVars = { ...injected, ...(options?.env ?? {}) };
            const envPrefix = Object.entries(envVars)
              .filter(([k]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k))
              .map(([k, v]) => `export ${k}=${shellQuote(v)}`)
              .join("; ");
            const cmdText = Array.isArray(command) ? command.map((c) => shellQuote(String(c))).join(" ") : String(command);
            const fullCmd = `${envPrefix ? `${envPrefix}; ` : ""}cd ${shellQuote(remoteCwd)} && ${cmdText}`;
            const res = await vm.ssh(fullCmd, {
              onStdout: (chunk) => {
                options?.onOutput?.(chunk, context, { stream: "stdout" });
              },
              onStderr: (chunk) => {
                options?.onOutput?.(chunk, context, { stream: "stderr" });
              },
            });
            await vm.download(remoteCwd, localCwd).catch(() => undefined);
            return ok({ exitCode: res.exitCode });
          } catch (e) {
            return {
              ok: false,
              error: new ExecutionError("spawn_error", e instanceof Error ? e.message : String(e)),
            };
          }
        }
      : this.#localCommands
        ? undefined
        : noComputer;

    const wrapped = wrapRedactedEnv(baseLocalEnv, getSecrets, exeCloudExec);
    this.#leases.set(key, { env: wrapped, expiresAt: now + EXECUTION_LEASE_MS });
    return wrapped;
  }

  async close(): Promise<void> {
    const vms = [...this.#exeVms.values()];
    this.#exeVms.clear();
    await Promise.allSettled(
      vms.map(async (p) => {
        const vm = await p;
        await vm.pause().catch(() => vm.rm().catch(() => undefined));
      }),
    );
  }
}
