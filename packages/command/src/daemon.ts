import { chmodSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { field, fields } from "@pol/boot/config";
import { type Context, Service } from "cordis";
import { extractGlobalFlags } from "./args.ts";
import type { CliIo } from "./cli-runner.ts";
import {
  cleanupStaleDaemon,
  type DaemonMeta,
  DEFAULT_IDLE_MS,
  deriveSocketPath,
  ensurePrivateDir,
  inspectSocketSafety,
  MAX_MESSAGE_BYTES,
  META_FILE,
  MIN_IDLE_MS,
  probeActiveDaemon,
  readDaemonMeta,
  safeUnlink,
  writePrivateFile,
} from "./daemon-client.ts";
import { stringifyJson } from "./json-codec.ts";
import type { ScopedPass } from "./pass.ts";
import { verifyDaemonBrokerToken } from "./pass-ops.ts";
import { ReadWriteLock } from "./rwlock.ts";

declare module "cordis" {
  interface Context {
    daemon: DaemonServerService;
  }
}

export interface DaemonServerConfig {
  readonly idleMs: number;
  readonly cityInput: string;
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer.unref === "function") timer.unref();
}

function stripYesFlag(argv: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? "";
    if (token === "--") {
      out.push(...argv.slice(i));
      break;
    }
    if (token === "--yes") continue;
    out.push(token);
  }
  return out;
}

function buildBrokerDeniedPayload(
  messageKey: string,
  nextStep: string,
  jsonMode: boolean,
): {
  readonly ok: false;
  readonly error: "forbidden";
  readonly message: string;
  readonly code: 1;
  readonly stdout: readonly string[];
  readonly stderr: readonly string[];
} {
  return {
    ok: false,
    error: "forbidden",
    message: messageKey,
    code: 1,
    stdout: jsonMode
      ? [
          stringifyJson({
            ok: false,
            error: {
              code: "forbidden",
              retryable: false,
              messageKey,
              nextStep,
            },
          }),
        ]
      : [],
    stderr: jsonMode ? [] : [`Error (forbidden): ${messageKey}`, `Next: ${nextStep}`],
  };
}

export class DaemonServerService extends Service {
  static readonly inject = ["commands", "cliRunner"];
  static readonly about = {
    title: "Daemon Server",
    summary: "Serves warm low-latency CLI executions over a private Unix socket",
    version: "0.1.0",
  };
  static readonly Config = fields<DaemonServerConfig>({
    idleMs: field.integer(MIN_IDLE_MS, 86_400_000, DEFAULT_IDLE_MS),
    cityInput: field.string(""),
  });

  readonly done: Promise<void>;
  private readonly config: DaemonServerConfig;
  private resolveDone!: () => void;
  private sockPath = "";
  private metaPath = "";
  private server: Server | undefined;
  private readonly activeSockets = new Set<Socket>();
  private readonly activeTasks = new Set<Promise<void>>();
  private readonly rwlock = new ReadWriteLock();
  private classifyQueue: Promise<void> = Promise.resolve();
  private activeExecs = 0;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private closing = false;
  private shutdownPromise: Promise<void> | undefined;

  constructor(ctx: Context, config: DaemonServerConfig) {
    super(ctx, "daemon");
    this.config = config;
    this.done = new Promise<void>((res) => {
      this.resolveDone = res;
    });
  }

  get socketPath(): string {
    return this.sockPath;
  }

  get metadataPath(): string {
    return this.metaPath;
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== undefined) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
  }

  private resetIdleTimer(): void {
    this.clearIdleTimer();
    if (this.closing || this.activeExecs > 0) return;
    this.idleTimer = setTimeout(() => {
      void this.shutdown();
    }, this.config.idleMs);
  }

  private trackTask(task: Promise<void>): void {
    this.activeTasks.add(task);
    void task.finally(() => {
      this.activeTasks.delete(task);
    });
  }

  private async classifyOperation(op: "exec" | "resume", argv: readonly string[], allowDynamicLookup: boolean): Promise<"read" | "write"> {
    if (op === "resume") return "write";
    let flags: ReturnType<typeof extractGlobalFlags>;
    try {
      flags = extractGlobalFlags(argv);
    } catch {
      return "write";
    }
    if (flags.dryRun || flags.help || flags.list || flags.schema) return "read";
    const [appName, cmdName] = flags.rest;
    if (!appName || !cmdName) return "write";
    const catalog = this.ctx.get("commandCatalog", false);
    const staticEntry = catalog ? await catalog.loadAppSchema(appName).catch(() => undefined) : undefined;
    const staticDesc = staticEntry?.commands[cmdName];
    if (staticDesc) {
      return staticDesc.effect === "read" ? "read" : "write";
    }
    if (!allowDynamicLookup) return "write";
    const dynamicDesc = this.ctx.commands.peekCommandDescriptor(appName, cmdName);
    if (dynamicDesc) {
      return dynamicDesc.effect === "read" ? "read" : "write";
    }
    return "write";
  }

  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.closing = true;
    this.clearIdleTimer();
    const server = this.server;
    const dataDir = this.ctx.commands.dataDir;
    const sockPath = this.sockPath;
    const metaPath = this.metaPath;
    this.shutdownPromise = (async () => {
      const closedServer = server
        ? new Promise<void>((res) => {
            server.close(() => res());
          })
        : Promise.resolve();
      await this.classifyQueue.catch(() => undefined);
      await Promise.allSettled([...this.activeTasks]);
      await this.rwlock.drain();
      for (const sock of [...this.activeSockets]) {
        if (!sock.destroyed) sock.end();
      }
      const forceTimer = setTimeout(() => {
        for (const sock of [...this.activeSockets]) {
          if (!sock.destroyed) sock.destroy();
        }
      }, 250);
      unrefTimer(forceTimer);
      await closedServer;
      clearTimeout(forceTimer);
      await this.ctx.commands.flush().catch(() => undefined);
      if (metaPath !== "") {
        try {
          const currentMeta = readDaemonMeta(dataDir);
          if (!currentMeta || currentMeta.pid === process.pid) {
            safeUnlink(metaPath, "file");
          }
        } catch {}
      }
      if (sockPath !== "") {
        try {
          safeUnlink(sockPath, "socket");
        } catch {}
      }
      this.resolveDone();
    })();
    return this.shutdownPromise;
  }

  async [Service.init](): Promise<void> {
    const commands = this.ctx.commands;
    const cliRunner = this.ctx.cliRunner;
    const dataDir = commands.dataDir;
    ensurePrivateDir(dataDir);
    const existing = await probeActiveDaemon(dataDir);
    if (existing) {
      throw new Error("A daemon is already running for this directory.");
    }
    cleanupStaleDaemon(dataDir);

    const sockPath = deriveSocketPath(dataDir);
    this.sockPath = sockPath;
    this.metaPath = join(dataDir, META_FILE);
    ensurePrivateDir(dirname(sockPath));
    if (inspectSocketSafety(sockPath) === "ok") {
      safeUnlink(sockPath, "socket");
    }

    const startedAt = Date.now();
    const cityInput = this.config.cityInput.trim();
    const server = createServer((socket) => {
      this.activeSockets.add(socket);
      socket.on("close", () => {
        this.activeSockets.delete(socket);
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
        const hasBrokerToken = Object.hasOwn(req, "brokerToken") && req.brokerToken !== undefined;
        const rawBrokerToken = typeof req.brokerToken === "string" ? req.brokerToken : undefined;
        if (req.op === "ping") {
          this.resetIdleTimer();
          writeReply({
            ok: true,
            pid: process.pid,
            dataDir,
            city: commands.cityDid,
            local: commands.local,
            idleMs: this.config.idleMs,
            uptimeMs: Date.now() - startedAt,
          });
          return;
        }
        if (req.op === "stop") {
          if (hasBrokerToken) {
            writeReply(
              {
                ok: false,
                stopped: false,
                error: "forbidden",
                message: "Broker tokens cannot stop the daemon or approve resume tokens.",
                code: 1,
              },
              true,
            );
            return;
          }
          this.clearIdleTimer();
          writeReply({ ok: true, stopped: true }, true);
          setImmediate(() => {
            void this.shutdown();
          });
          return;
        }
        if ((req.op === "exec" || req.op === "resume") && Array.isArray(req.argv) && req.argv.every((item) => typeof item === "string")) {
          const op = req.op;
          const argv = req.argv;
          const jsonMode = argv.includes("--json");
          if (op === "resume" && hasBrokerToken) {
            writeReply(
              buildBrokerDeniedPayload(
                "Broker tokens cannot stop the daemon or approve resume tokens.",
                'Run "pol resume <token>" directly as the account owner without a broker token.',
                jsonMode,
              ),
              true,
            );
            return;
          }
          let brokerPass: ScopedPass | undefined;
          let execArgv: readonly string[] = argv;
          if (hasBrokerToken) {
            if (rawBrokerToken === undefined) {
              writeReply(
                buildBrokerDeniedPayload(
                  "Invalid or revoked daemon broker token.",
                  'Request a fresh broker credential with "pol pass grant --mode broker".',
                  jsonMode,
                ),
                true,
              );
              return;
            }
            const verified = verifyDaemonBrokerToken(dataDir, rawBrokerToken);
            if (!verified.ok) {
              writeReply(
                buildBrokerDeniedPayload(
                  verified.error.messageKey,
                  verified.error.nextStep ?? 'Request a fresh broker credential with "pol pass grant --mode broker".',
                  jsonMode,
                ),
                true,
              );
              return;
            }
            brokerPass = verified.data;
            execArgv = stripYesFlag(argv);
          }
          const stdinText = op === "exec" && typeof req.stdin === "string" ? req.stdin : "";
          this.activeExecs += 1;
          this.clearIdleTimer();
          const runTask = async (skipCatchUp: boolean): Promise<void> => {
            try {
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
                    ? await cliRunner.runResume(execArgv, capturedIo, { warm: true })
                    : await cliRunner.runCommand(execArgv, capturedIo, {
                        warm: true,
                        ...(skipCatchUp ? { skipCatchUp: true } : {}),
                        ...(brokerPass ? { brokerPass } : {}),
                      });
              } catch (err) {
                stderrLines.push(`pol daemon: ${err instanceof Error ? err.message : String(err)}`);
                code = 1;
              }
              writeReply({ code, stdout: stdoutLines, stderr: stderrLines });
            } finally {
              this.activeExecs -= 1;
              if (this.activeExecs === 0 && !this.closing) this.resetIdleTimer();
            }
          };
          this.classifyQueue = this.classifyQueue.then(async () => {
            const effect = await this.classifyOperation(op, execArgv, !this.rwlock.hasPendingWrite).catch(() => "write" as const);
            if (effect === "write") {
              this.trackTask(this.rwlock.runWrite(() => runTask(false)).catch(() => undefined));
              return;
            }
            const readTask = (async () => {
              let needsUpgrade = false;
              await this.rwlock.runRead(async () => {
                if (await commands.needsCatchUp()) {
                  needsUpgrade = true;
                  return;
                }
                if ((await this.classifyOperation(op, execArgv, true).catch(() => "write" as const)) !== "read") {
                  needsUpgrade = true;
                  return;
                }
                await runTask(true);
              });
              if (needsUpgrade) {
                await this.rwlock.runWrite(() => runTask(false));
              }
            })().catch(() => undefined);
            this.trackTask(readTask);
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
        this.activeSockets.delete(socket);
      });
    });

    this.server = server;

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
              dataDir,
              city: commands.cityDid,
              ...(cityInput !== "" ? { cityInput } : {}),
              local: commands.local,
              idleMs: this.config.idleMs,
              startedAt,
            };
            writePrivateFile(this.metaPath, stringifyJson(meta));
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
      try {
        server.close();
      } catch {}
      try {
        safeUnlink(sockPath, "socket");
      } catch {}
      throw err;
    }

    this.ctx.effect(() => {
      this.resetIdleTimer();
      return () => this.shutdown();
    }, "daemon.socket");
  }
}

export default DaemonServerService;
