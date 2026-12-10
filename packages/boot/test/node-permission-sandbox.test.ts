import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { prepareWorkerPlugin, SandboxError, WorkerSandbox } from "@pol/boot/sandbox";
import { CityService, ClockService, DataService, KeyService, ProjectionService, RecordClient } from "@pol/device";
import { ViewService } from "@pol/views";
import { randomSecretKey, secretKeySigner } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";

const spawnedPids: number[] = [];

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: (...args: Parameters<typeof actual.spawn>) => {
      const child = actual.spawn(...args);
      if (typeof child.pid === "number") spawnedPids.push(child.pid);
      return child;
    },
  };
});

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";

const cleanups: (() => Promise<void>)[] = [];

function isProcessAliveOrZombie(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "ESRCH") {
      return false;
    }
    return true;
  }
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
  while (spawnedPids.length > 0) {
    const pid = spawnedPids.pop();
    if (pid !== undefined) {
      expect(isProcessAliveOrZombie(pid)).toBe(false);
    }
  }
});

async function createHost(): Promise<Context> {
  const root = new Context();
  await root.use(KeyService, { sensitive: [] });
  await root.use(DataService, { space: "personal", keep: "memory", name: "node-perm-data", attachToPod: false });
  await root.use(RecordClient, { directory: "https://dir.test", dev: true, keep: "memory", name: "node-perm-records" });
  await root.use(CityService, { city: CITY, label: "Zuzalu", freshMs: 5_000 });
  await root.use(ClockService);
  await root.use(ProjectionService);
  await root.use(ViewService, { open: ["app.page"] });
  root.keys.load({ did: ALICE, signer: secretKeySigner(randomSecretKey()) });
  cleanups.push(() => root.fiber.dispose());
  return root;
}

test("prototype-chain and builtin escapes stay confined inside isolated --permission child process with unreachable process/report and no fs/proc/worker/net", async () => {
  const root = await createHost();
  const canaryKey = "POL_SANDBOX_HOST_SECRET_CANARY";
  process.env[canaryKey] = "top-secret-host-token";
  cleanups.push(async () => {
    delete process.env[canaryKey];
  });

  let inboundHits = 0;
  const server = createServer((socket) => {
    inboundHits += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  );
  const addr = server.address();
  const port = typeof addr === "object" && addr !== null ? addr.port : 0;
  expect(port).toBeGreaterThan(0);

  const probeCode = `(require) => {
    const { defineCommands, s } = require("@pol/app-kit");
    return {
      name: "escape-audit",
      inject: ["data", "commands"],
      apply(ctx) {
        ctx.commands.register(defineCommands({
          audit: {
            doc: "Audit prototype-chain and Node builtin escapes.",
            effect: "read",
            args: s.object({ port: s.int(), canaryKey: s.string(80) }),
            run: async ({ port, canaryKey }) => {
              const codeOf = (err) => {
                if (err && typeof err === "object" && typeof err.code === "string") return err.code;
                if (err instanceof Error) return err.name + ":" + err.message;
                return String(err);
              };

              const globalProcessType = typeof globalThis.process;

              let protoProcess;
              try {
                protoProcess = ({}).constructor.constructor("return process")();
              } catch (err) {
                protoProcess = codeOf(err);
              }

              let intrinsicProcess;
              try {
                intrinsicProcess = TextEncoder.constructor("return process")();
              } catch (err) {
                intrinsicProcess = codeOf(err);
              }

              let rpcErrProcess;
              try {
                await ctx.data.write("ungranted/secret", "k1", { leak: true });
              } catch (rpcErr) {
                try {
                  rpcErrProcess = rpcErr.constructor.constructor("return process")();
                } catch (err) {
                  rpcErrProcess = codeOf(err);
                }
              }

              let importNodeProcess = "ALLOWED";
              try {
                const mod = await import("node:process");
                if (mod?.default?.env?.[canaryKey] || mod?.default?.report?.getReport()) {
                  importNodeProcess = "LEAKED";
                }
              } catch (err) {
                importNodeProcess = codeOf(err);
              }

              let importBareProcess = "ALLOWED";
              try {
                await import("process");
              } catch (err) {
                importBareProcess = codeOf(err);
              }

              let uppercaseSchemeImport = "ALLOWED";
              try {
                await import("DATA:text/javascript,export default 1");
              } catch (err) {
                uppercaseSchemeImport = codeOf(err);
              }

              let uppercaseFileImport = "ALLOWED";
              try {
                await import("FILE:///etc/hosts");
              } catch (err) {
                uppercaseFileImport = codeOf(err);
              }

              let testSubpathImport = "ALLOWED";
              try {
                await import("node:test/reporters");
              } catch (err) {
                testSubpathImport = codeOf(err);
              }

              let fsReadResult = "ALLOWED";
              try {
                const fsMod = await import("node:fs");
                fsMod.readFileSync("/etc/hosts", "utf8");
              } catch (err) {
                fsReadResult = codeOf(err);
              }

              let childProcResult = "ALLOWED";
              try {
                const cpMod = await import("node:child_process");
                cpMod.spawnSync("echo", ["escaped"]);
              } catch (err) {
                childProcResult = codeOf(err);
              }

              let workerResult = "ALLOWED";
              try {
                const wtMod = await import("node:worker_threads");
                const w = new wtMod.Worker("1 + 1", { eval: true });
                await w.terminate();
              } catch (err) {
                workerResult = codeOf(err);
              }

              let fetchResult = "ALLOWED";
              try {
                const fn = typeof fetch === "function" ? fetch : TextEncoder.constructor("return fetch")();
                await fn("http://127.0.0.1:" + String(port));
              } catch (err) {
                fetchResult = codeOf(err);
              }

              let netResult = "ALLOWED";
              try {
                const netMod = await import("node:net");
                await new Promise((resolve, reject) => {
                  const sock = netMod.connect(port, "127.0.0.1", () => {
                    sock.destroy();
                    resolve(null);
                  });
                  sock.on("error", reject);
                });
              } catch (err) {
                netResult = codeOf(err);
              }

              let sqliteResult = "ALLOWED";
              try {
                const sqMod = await import("node:sqlite");
                const db = new sqMod.DatabaseSync("/etc/hosts");
                db.close();
              } catch (err) {
                sqliteResult = codeOf(err);
              }

              let osResult = "ALLOWED";
              try {
                const osMod = await import("node:os");
                void osMod.userInfo();
              } catch (err) {
                osResult = codeOf(err);
              }

              return {
                ok: true,
                data: {
                  globalProcessType,
                  protoProcess: String(protoProcess),
                  intrinsicProcess: String(intrinsicProcess),
                  rpcErrProcess: String(rpcErrProcess),
                  importNodeProcess,
                  importBareProcess,
                  uppercaseSchemeImport,
                  uppercaseFileImport,
                  testSubpathImport,
                  fsReadResult,
                  childProcResult,
                  workerResult,
                  fetchResult,
                  netResult,
                  sqliteResult,
                  osResult,
                },
              };
            },
          },
        }));
      },
    };
  }`;

  const pidCountBefore = spawnedPids.length;
  const prepared = await prepareWorkerPlugin("escape-audit", probeCode, { timeoutMs: 3_000 });
  cleanups.push(() => prepared.dispose());
  const guestPid = spawnedPids[pidCountBefore] ?? 0;
  expect(guestPid).toBeGreaterThan(0);
  expect(guestPid).not.toBe(process.pid);
  expect(isProcessAliveOrZombie(guestPid)).toBe(true);

  const scoped = root.intercept("data", { read: ["allowed/only"], write: ["allowed/only"] });
  await scoped.use(prepared.plugin);

  const out = (await prepared.invokeCommand("audit", {
    port,
    canaryKey,
  })) as {
    ok: boolean;
    data: {
      globalProcessType: string;
      protoProcess: string;
      intrinsicProcess: string;
      rpcErrProcess: string;
      importNodeProcess: string;
      importBareProcess: string;
      uppercaseSchemeImport: string;
      uppercaseFileImport: string;
      testSubpathImport: string;
      fsReadResult: string;
      childProcResult: string;
      workerResult: string;
      fetchResult: string;
      netResult: string;
      sqliteResult: string;
      osResult: string;
    };
  };

  expect(out.ok).toBe(true);
  expect(out.data.globalProcessType).toBe("undefined");
  expect(out.data.protoProcess).toMatch(/^ReferenceError:/);
  expect(out.data.intrinsicProcess).toMatch(/^ReferenceError:/);
  expect(out.data.rpcErrProcess).toMatch(/^ReferenceError:/);
  expect(out.data.importNodeProcess).toBe("ERR_ACCESS_DENIED");
  expect(out.data.importBareProcess).toBe("ERR_ACCESS_DENIED");
  expect(out.data.uppercaseSchemeImport).toBe("ERR_ACCESS_DENIED");
  expect(out.data.uppercaseFileImport).toBe("ERR_ACCESS_DENIED");
  expect(out.data.testSubpathImport).toBe("ERR_ACCESS_DENIED");
  expect(out.data.fsReadResult).toBe("ERR_ACCESS_DENIED");
  expect(out.data.childProcResult).toBe("ERR_ACCESS_DENIED");
  expect(out.data.workerResult).toBe("ERR_ACCESS_DENIED");
  expect(out.data.fetchResult).not.toBe("ALLOWED");
  expect(out.data.netResult).toBe("ERR_ACCESS_DENIED");
  expect(out.data.sqliteResult).toBe("ERR_ACCESS_DENIED");
  expect(out.data.osResult).toBe("ERR_ACCESS_DENIED");
  expect(inboundHits).toBe(0);

  await prepared.dispose();
  expect(isProcessAliveOrZombie(guestPid)).toBe(false);
});

test("abrupt child process exit mid-command rejects immediately with SandboxError and leaves zero zombie processes", async () => {
  const root = await createHost();
  const crashCode = `(require) => {
    const { defineCommands } = require("@pol/app-kit");
    return {
      name: "crasher",
      commands: defineCommands({
        waitForever: {
          doc: "Await a promise that never settles.",
          effect: "read",
          run: () => new Promise(() => {}),
        },
      }),
      apply() {},
    };
  }`;

  const pidCountBefore = spawnedPids.length;
  const box = await WorkerSandbox.start(root, "crasher", crashCode, { timeoutMs: 8_000 });
  cleanups.push(() => box.terminate());
  const guestPid = spawnedPids[pidCountBefore] ?? 0;
  expect(guestPid).toBeGreaterThan(0);
  expect(guestPid).not.toBe(process.pid);
  expect(isProcessAliveOrZombie(guestPid)).toBe(true);

  const t0 = performance.now();
  const pendingCmd = box.invokeCommand("waitForever", {});
  setTimeout(() => {
    try {
      process.kill(guestPid, "SIGTERM");
    } catch {}
  }, 25);

  await expect(pendingCmd).rejects.toBeInstanceOf(SandboxError);
  const elapsedMs = performance.now() - t0;

  expect(elapsedMs).toBeLessThan(1_500);
  expect(box.terminated).toBe(true);
  expect(isProcessAliveOrZombie(guestPid)).toBe(false);
});

test(">64 MB allocation OOM inside a plugin command aborts guest V8 heap, rejects immediately with SandboxError, and leaves zero zombie processes", async () => {
  const root = await createHost();
  const oomCode = `(require) => {
    const { defineCommands } = require("@pol/app-kit");
    return {
      name: "oom-guest",
      commands: defineCommands({
        exhaustHeap: {
          doc: "Allocate >64 MB on V8 old space heap.",
          effect: "read",
          run: async () => {
            const chunks = [];
            for (let i = 0; i < 120; i++) {
              chunks.push(new Array(131072).fill(i));
            }
            return { ok: true, data: { allocatedMb: chunks.length } };
          },
        },
      }),
      apply() {},
    };
  }`;

  const pidCountBefore = spawnedPids.length;
  const box = await WorkerSandbox.start(root, "oom-guest", oomCode, { timeoutMs: 8_000 });
  cleanups.push(() => box.terminate());
  const guestPid = spawnedPids[pidCountBefore] ?? 0;
  expect(guestPid).toBeGreaterThan(0);
  expect(guestPid).not.toBe(process.pid);
  expect(isProcessAliveOrZombie(guestPid)).toBe(true);

  const t0 = performance.now();
  await expect(box.invokeCommand("exhaustHeap", {})).rejects.toBeInstanceOf(SandboxError);
  const elapsedMs = performance.now() - t0;

  expect(elapsedMs).toBeLessThan(4_000);
  expect(box.terminated).toBe(true);
  expect(isProcessAliveOrZombie(guestPid)).toBe(false);
});

test("CLI rolldown build succeeds with entry bundle pol.mjs <= 30 kB and zero node:vm or worker_threads sandbox fallback", () => {
  const repoRoot = resolve(import.meta.dirname, "..", "..", "..");
  const distEntry = join(repoRoot, "apps", "cli", "dist", "pol.mjs");
  let tempDir: string | undefined;
  try {
    let entryPath = distEntry;
    if (!existsSync(entryPath)) {
      tempDir = mkdtempSync(join(tmpdir(), "pol-cli-bundle-gate-"));
      const rolldownBin = join(repoRoot, "node_modules", ".bin", "rolldown");
      execFileSync(rolldownBin, ["-c", "apps/cli/rolldown.config.mjs", "--dir", tempDir], {
        cwd: repoRoot,
        stdio: "pipe",
      });
      entryPath = join(tempDir, "pol.mjs");
    }
    const sizeBytes = statSync(entryPath).size;
    expect(sizeBytes).toBeGreaterThan(0);
    expect(sizeBytes).toBeLessThanOrEqual(30 * 1024);

    const hostSrc = readFileSync(join(repoRoot, "packages", "boot", "src", "sandbox", "worker-host.ts"), "utf8");
    expect(hostSrc).not.toContain("worker_threads");
    expect(hostSrc).not.toContain("node:vm");
    expect(hostSrc).not.toContain("NodeWorkerModule");
  } finally {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  }
});
