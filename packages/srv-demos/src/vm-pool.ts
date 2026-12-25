import { spawnSync } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, sep } from "node:path";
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
import { redactKeptToolText } from "rakazo-context";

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
    secretValues: string[],
  ) => Promise<Result<ShellExecResult, ExecutionError>>,
): ExecutionEnv {
  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === "exec") {
        return (
          command: string | readonly string[],
          options: ShellExecOptions | undefined,
          context: Context,
        ): Promise<Result<ShellExecResult, ExecutionError>> => {
          const injected = getSecrets();
          const secretValues = Object.values(injected);
          if (exeCloudExec) {
            return exeCloudExec(command, options, context, injected, secretValues);
          }
          const origOnOutput = options?.onOutput;
          const onOutput = origOnOutput
            ? (text: string, ctx: Context, info: ShellOutputInfo) => {
                origOnOutput(redactKeptToolText(text, secretValues), ctx, info);
              }
            : undefined;
          const mergedOptions: ShellExecOptions = {
            ...options,
            env: { ...injected, ...(options?.env ?? {}) },
            ...(onOutput ? { onOutput } : {}),
          };
          return target.exec(command, mergedOptions, context);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

interface LocalFileMeta {
  readonly fullPath: string;
  readonly sig: string;
  readonly mode: number;
}

function scanWorkspaceFiles(rootDir: string): Map<string, LocalFileMeta> {
  const out = new Map<string, LocalFileMeta>();
  const walk = (dir: string): void => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name === ".git" || ent.name === "node_modules") continue;
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
        continue;
      }
      if (!ent.isFile()) continue;
      const rel = relative(rootDir, full).split(sep).join("/");
      if (shouldSkipPortableWorkspaceFile(rel)) continue;
      const st = statSync(full, { throwIfNoEntry: false });
      if (!st) continue;
      out.set(rel, {
        fullPath: full,
        sig: `${st.size}:${Math.trunc(st.mtimeMs)}`,
        mode: st.mode & 0o777,
      });
    }
  };
  walk(rootDir);
  return out;
}

interface PersistedVmEntry {
  readonly vmName: string;
  readonly files: Record<string, string>;
}

export class DemosVmPool {
  readonly #dataDir: string;
  readonly #vault: AgentSecretVault;
  readonly #skillsRoot: string | undefined;
  readonly #leases = new Map<string, ActiveVmLease>();
  readonly #syncedWorkspaces = new Set<string>();
  readonly #exeVms = new Map<string, Promise<VM>>();
  readonly #vmNames = new Map<string, string>();
  readonly #vmFileSnapshots = new Map<string, Map<string, string>>();
  readonly #exeToken: string | undefined;
  readonly #exePool: string;
  readonly #sshTargetFactory: ((botKey: string) => SshTarget | undefined) | undefined;

  constructor(opts: {
    dataDir: string;
    vault: AgentSecretVault;
    skillsRoot?: string;
    exeToken?: string;
    exePool?: string;
    sshTargetFactory?: (botKey: string) => SshTarget | undefined;
  }) {
    this.#dataDir = opts.dataDir;
    this.#vault = opts.vault;
    this.#skillsRoot = opts.skillsRoot;
    this.#exeToken = opts.exeToken?.trim() || undefined;
    this.#exePool = opts.exePool?.trim() || "demospol";
    this.#sshTargetFactory = opts.sshTargetFactory;
    this.#loadPersistedVmState();
  }

  #vmStateFilePath(): string {
    return join(this.#dataDir, "exe-vms.json");
  }

  #loadPersistedVmState(): void {
    try {
      const raw = JSON.parse(readFileSync(this.#vmStateFilePath(), "utf8")) as Record<string, PersistedVmEntry>;
      for (const [key, entry] of Object.entries(raw)) {
        if (typeof entry?.vmName === "string" && entry.vmName) {
          this.#vmNames.set(key, entry.vmName);
          if (entry.files && typeof entry.files === "object") {
            this.#vmFileSnapshots.set(key, new Map(Object.entries(entry.files)));
          }
        }
      }
    } catch {}
  }

  #savePersistedVmState(): void {
    try {
      const out: Record<string, PersistedVmEntry> = {};
      for (const [key, vmName] of this.#vmNames.entries()) {
        const snap = this.#vmFileSnapshots.get(key);
        out[key] = {
          vmName,
          files: snap ? Object.fromEntries(snap) : {},
        };
      }
      mkdirSync(this.#dataDir, { recursive: true });
      writeFileSync(this.#vmStateFilePath(), JSON.stringify(out, null, 2), { mode: 0o600 });
    } catch {}
  }

  botWorkspaceDir(ownerId: string, botId: string): string {
    const ownerHash = createHash("sha256").update(ownerId).digest("hex").slice(0, 12);
    const rel = resolveBotWorkspacePath("team", `${ownerHash}-${botId}`, "outputs");
    const baseDir = join(this.#dataDir, "workspaces", dirname(rel));
    mkdirSync(join(baseDir, "outputs"), { recursive: true });
    mkdirSync(join(baseDir, "inputs"), { recursive: true });
    if (this.#skillsRoot && existsSync(this.#skillsRoot) && !this.#syncedWorkspaces.has(baseDir)) {
      const destSkills = join(baseDir, ".agents", "skills");
      mkdirSync(destSkills, { recursive: true });
      cpSync(this.#skillsRoot, destSkills, { recursive: true, force: true });
      this.#syncedWorkspaces.add(baseDir);
    }
    return baseDir;
  }

  writeCustomSkillToWorkspace(ownerId: string, botId: string, slug: string, markdown: string): void {
    const ws = this.botWorkspaceDir(ownerId, botId);
    const safeSlug = slug.replace(/[^a-zA-Z0-9_-]/g, "-");
    const skillDir = join(ws, ".agents", "skills", safeSlug);
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, "SKILL.md"), markdown, "utf8");
  }

  shouldSkipSnapshotPath(relativePath: string): boolean {
    return shouldSkipPortableWorkspaceFile(relativePath);
  }

  #ensureExeVm(key: string, localCwd: string, remoteCwd: string): Promise<VM> {
    const existing = this.#exeVms.get(key);
    if (existing) return existing;
    const vmTag = `demos-${createHash("sha256").update(key).digest("hex").slice(0, 12)}`;
    const created = (async () => {
      const client = exedev(this.#exeToken ? { token: this.#exeToken } : {});
      const savedName = this.#vmNames.get(key);
      if (savedName) {
        const candidate = client.vm(savedName);
        const probe = await candidate.ssh(`test -d ${shellQuote(remoteCwd)}`).catch(() => undefined);
        if (probe && probe.exitCode === 0) {
          return candidate;
        }
        this.#vmNames.delete(key);
        this.#vmFileSnapshots.delete(key);
      }

      const listed = await client.ls().catch(() => []);
      const sortedCandidates = [
        ...listed.filter((item) => item.tags.includes(vmTag)),
        ...listed.filter((item) => !item.tags.includes(vmTag)),
      ];
      for (const candidate of sortedCandidates) {
        const probe = await candidate
          .ssh(`test -d ${shellQuote(remoteCwd)}/inputs && test -d ${shellQuote(remoteCwd)}/outputs`)
          .catch(() => undefined);
        if (probe && probe.exitCode === 0) {
          this.#vmNames.set(key, candidate.name);
          if (!this.#vmFileSnapshots.has(key)) {
            const seeded = new Map<string, string>();
            const cutoff = Date.now() - 5 * 60_000;
            for (const [rel, meta] of scanWorkspaceFiles(localCwd).entries()) {
              const mtime = Number(meta.sig.split(":")[1] ?? "0");
              if (mtime > 0 && mtime < cutoff) seeded.set(rel, meta.sig);
            }
            this.#vmFileSnapshots.set(key, seeded);
          }
          this.#savePersistedVmState();
          return candidate;
        }
      }

      const vm = await client.new({
        pool: this.#exePool,
        "no-email": true,
        egress: "all",
        tag: vmTag,
      });
      await vm.ssh(
        `if [ ! -d /workspace ]; then (mkdir -p /workspace 2>/dev/null || (sudo -n mkdir -p /workspace && sudo -n chown $(id -u):$(id -g) /workspace)); fi && mkdir -p ${shellQuote(remoteCwd)}/outputs ${shellQuote(remoteCwd)}/inputs`,
      );
      this.#vmNames.set(key, vm.name);
      this.#savePersistedVmState();
      return vm;
    })();
    created.catch(() => {
      this.#exeVms.delete(key);
    });
    this.#exeVms.set(key, created);
    return created;
  }

  async #syncLocalChangesToVm(key: string, vm: VM, localCwd: string, remoteCwd: string): Promise<void> {
    const currentFiles = scanWorkspaceFiles(localCwd);
    const prev = this.#vmFileSnapshots.get(key);
    if (!prev) {
      await vm.upload(localCwd, remoteCwd).catch(() => undefined);
      const seeded = new Map<string, string>();
      for (const [rel, meta] of currentFiles.entries()) seeded.set(rel, meta.sig);
      this.#vmFileSnapshots.set(key, seeded);
      this.#savePersistedVmState();
      return;
    }
    let changed = false;
    for (const [rel, meta] of currentFiles.entries()) {
      if (prev.get(rel) === meta.sig) continue;
      await vm.writeFile(posix.join(remoteCwd, rel), readFileSync(meta.fullPath), { mode: meta.mode }).catch(() => undefined);
      prev.set(rel, meta.sig);
      changed = true;
    }
    if (changed) this.#savePersistedVmState();
  }

  async #syncRemoteChangesFromVm(key: string, vm: VM, localCwd: string, remoteCwd: string, marker: string): Promise<void> {
    const pullCmd =
      `cd ${shellQuote(remoteCwd)} && ` +
      `if [ -f ${shellQuote(marker)} ]; then ` +
      `tmp="/tmp/.demos-list-$$"; find . -type f ! -path './.git/*' ! -path './node_modules/*' \\( -newer ${shellQuote(marker)} -o -cnewer ${shellQuote(marker)} \\) -print0 > "$tmp" 2>/dev/null; ` +
      `rm -f ${shellQuote(marker)}; ` +
      `if [ -s "$tmp" ]; then printf 'T'; tar --null -czf - -T "$tmp" 2>/dev/null; else printf 'N'; fi; ` +
      `rm -f "$tmp"; ` +
      `else printf 'N'; fi`;
    const pulled = await vm.ssh(pullCmd, { maxOutputBytes: Number.MAX_SAFE_INTEGER }).catch(() => undefined);
    if (!pulled || pulled.exitCode !== 0 || pulled.stdoutBytes.byteLength <= 1 || pulled.stdoutBytes[0] !== 0x54) {
      return;
    }
    const tgz = pulled.stdoutBytes.subarray(1);
    spawnSync("tar", ["-xzf", "-", "-C", localCwd], { input: tgz });
    const refreshed = scanWorkspaceFiles(localCwd);
    const snap = this.#vmFileSnapshots.get(key) ?? new Map<string, string>();
    for (const [rel, meta] of refreshed.entries()) snap.set(rel, meta.sig);
    this.#vmFileSnapshots.set(key, snap);
    this.#savePersistedVmState();
  }

  resolveEnv(scope: { ownerId: string; botId: string }): ExecutionEnv {
    const key = `${scope.ownerId}:${scope.botId}`;
    const now = Date.now();
    const current = this.#leases.get(key);
    if (current && current.expiresAt > now) {
      current.expiresAt = now + EXECUTION_LEASE_MS;
      return current.env;
    }
    const getSecrets = () => this.#vault.getAllEnvSecrets(scope.ownerId, scope.botId);
    const sshTarget = this.#sshTargetFactory?.(key);
    const localCwd = this.botWorkspaceDir(scope.ownerId, scope.botId);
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

    const baseLocalEnv = new NodeExecutionEnv({ cwd: localCwd });
    const exeCloudExec = this.#exeToken
      ? async (
          command: string | readonly string[],
          options: ShellExecOptions | undefined,
          context: Context,
          injected: Record<string, string>,
          secretValues: string[],
        ): Promise<Result<ShellExecResult, ExecutionError>> => {
          try {
            const vm = await this.#ensureExeVm(key, localCwd, remoteCwd);
            await this.#syncLocalChangesToVm(key, vm, localCwd, remoteCwd);
            const marker = `/tmp/.demos-mark-${randomBytes(6).toString("hex")}`;
            const envVars = { ...injected, ...(options?.env ?? {}) };
            const envPrefix = Object.entries(envVars)
              .filter(([k]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k))
              .map(([k, v]) => `export ${k}=${shellQuote(v)}`)
              .join("; ");
            const cmdText = Array.isArray(command) ? command.map((c) => shellQuote(String(c))).join(" ") : String(command);
            const fullCmd = `touch ${shellQuote(marker)}; ${envPrefix ? `${envPrefix}; ` : ""}cd ${shellQuote(remoteCwd)} && (${cmdText})`;
            const res = await vm.ssh(fullCmd, {
              onStdout: (chunk) => {
                options?.onOutput?.(redactKeptToolText(chunk, secretValues), context, { stream: "stdout" });
              },
              onStderr: (chunk) => {
                options?.onOutput?.(redactKeptToolText(chunk, secretValues), context, { stream: "stderr" });
              },
            });
            await this.#syncRemoteChangesFromVm(key, vm, localCwd, remoteCwd, marker);
            return ok({ exitCode: res.exitCode });
          } catch (e) {
            return {
              ok: false,
              error: new ExecutionError("spawn_error", e instanceof Error ? e.message : String(e)),
            };
          }
        }
      : undefined;

    const wrapped = wrapRedactedEnv(baseLocalEnv, getSecrets, exeCloudExec);
    this.#leases.set(key, { env: wrapped, expiresAt: now + EXECUTION_LEASE_MS });
    return wrapped;
  }

  async close(): Promise<void> {
    this.#savePersistedVmState();
    this.#exeVms.clear();
    this.#leases.clear();
  }
}
