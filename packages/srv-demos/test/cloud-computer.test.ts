import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { Connection, localDaemon, RemoteExecutionEnv } from "@earendil-works/pi-env";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COMPUTER_READY_MARKER,
  EGRESS_SCRIPT_REMOTE_PATH,
  type ManagedGatewayTransport,
  openPiEnvWebSocketTransport,
  PI_ENV_GATEWAY_PY,
  SyncGatewayFileClient,
} from "../src/cloud-computers.ts";
import type { DemosServer } from "../src/index.ts";
import { AgentSecretVault, DemosVmPool, REMOTE_EXEC_ABORT_FALLBACK_MS } from "../src/vm-pool.ts";
import { closeServer, makeDataDir, obey, openServer, tell } from "./support.ts";

const FAKE_VM_GATEWAY_WORKER_JS = `
const { spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { parentPort, workerData } = require("node:worker_threads");

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const daemonBin = workerData.daemonBin;
const vms = new Map();

function encodeServerWsFrame(opcode, payload) {
  const len = payload.byteLength;
  let head;
  if (len < 126) {
    head = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | opcode;
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([head, payload]);
}

function isWithin(root, target) {
  return target === root || target.startsWith(root + path.sep);
}

function realAncestor(target) {
  let cur = target;
  for (;;) {
    if (fs.lstatSync(cur, { throwIfNoEntry: false })) {
      return fs.realpathSync(cur);
    }
    const parent = path.dirname(cur);
    if (parent === cur) return cur;
    cur = parent;
  }
}

function resolveConfined(rootRaw, targetRaw, allowMissing) {
  if (!rootRaw || !path.isAbsolute(rootRaw) || rootRaw.includes("\\0") || !targetRaw || targetRaw.includes("\\0")) {
    return { status: "invalid" };
  }
  if (!fs.existsSync(rootRaw)) return { status: "not_found" };
  const normRoot = path.resolve(rootRaw);
  const realRoot = fs.realpathSync(normRoot);
  let full;
  if (path.isAbsolute(targetRaw)) {
    const normTarget = path.resolve(targetRaw);
    if (isWithin(normRoot, normTarget)) {
      const rel = path.relative(normRoot, normTarget);
      full = rel ? path.resolve(realRoot, rel) : realRoot;
    } else {
      full = normTarget;
    }
  } else {
    full = path.resolve(realRoot, targetRaw);
  }
  if (!isWithin(realRoot, full)) return { status: "forbidden" };
  if (fs.lstatSync(full, { throwIfNoEntry: false })) {
    let realFull;
    try {
      realFull = fs.realpathSync(full);
    } catch {
      return { status: "forbidden" };
    }
    if (!isWithin(realRoot, realFull)) return { status: "forbidden" };
    return { status: "ok", resolved: realFull, realRoot };
  }
  if (!allowMissing) return { status: "not_found" };
  const anc = realAncestor(full);
  if (!isWithin(realRoot, anc)) return { status: "forbidden" };
  return { status: "ok", resolved: full, realRoot };
}

function closeVmEntry(entry) {
  return new Promise((resolve) => {
    for (const child of entry.children) {
      try {
        child.kill("SIGKILL");
      } catch {}
    }
    entry.children.clear();
    for (const sock of entry.sockets) {
      try {
        sock.destroy();
      } catch {}
    }
    entry.sockets.clear();
    entry.server.close(() => resolve());
    if (typeof entry.server.closeAllConnections === "function") {
      entry.server.closeAllConnections();
    }
  });
}

function createVmServer(name, flagsBuffer) {
  const flags = new Int32Array(flagsBuffer);
  const entry = {
    name,
    flags,
    gateSecret: "",
    vmToken: "",
    sockets: new Set(),
    children: new Set(),
    server: null,
  };

  const server = http.createServer((req, res) => {
    res.setHeader("Connection", "close");
    if (Atomics.load(flags, 0) !== 1 || Atomics.load(flags, 2) === 1) {
      res.writeHead(503);
      res.end("Service Unavailable");
      return;
    }
    const auth = String(req.headers.authorization || "");
    const gateAuth = String(req.headers["x-pi-env-auth"] || "");
    if (!entry.gateSecret || gateAuth !== entry.gateSecret || !entry.vmToken || auth !== "Bearer " + entry.vmToken) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    const parsed = new URL(req.url || "/", "http://127.0.0.1");
    if (parsed.pathname !== "/__demos_file") {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    const rootRaw = parsed.searchParams.get("root") || "";
    const targetRaw = parsed.searchParams.get("path") || "";

    if (req.method === "GET") {
      const checked = resolveConfined(rootRaw, targetRaw, false);
      if (checked.status === "invalid") {
        res.writeHead(400);
        res.end("Invalid workspace path");
        return;
      }
      if (checked.status === "forbidden") {
        res.writeHead(403);
        res.end("Outside this Bot's workspace");
        return;
      }
      if (checked.status === "not_found") {
        res.writeHead(404);
        res.end("Workspace file not found");
        return;
      }
      try {
        const st = fs.statSync(checked.resolved);
        if (st.isDirectory()) {
          res.writeHead(400);
          res.end("Workspace path is a directory");
          return;
        }
        const data = fs.readFileSync(checked.resolved);
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(data.byteLength) });
        res.end(data);
      } catch (err) {
        res.writeHead(500);
        res.end(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    if (req.method === "PUT") {
      const checked = resolveConfined(rootRaw, targetRaw, true);
      if (checked.status === "invalid") {
        res.writeHead(400);
        res.end("Invalid workspace path");
        return;
      }
      if (checked.status === "forbidden") {
        res.writeHead(403);
        res.end("Outside this Bot's workspace");
        return;
      }
      if (checked.status === "not_found") {
        res.writeHead(404);
        res.end("Workspace root not found");
        return;
      }
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        try {
          const parent = path.dirname(checked.resolved);
          fs.mkdirSync(parent, { recursive: true });
          if (!isWithin(checked.realRoot, fs.realpathSync(parent))) {
            res.writeHead(403);
            res.end("Outside this Bot's workspace");
            return;
          }
          fs.writeFileSync(checked.resolved, Buffer.concat(chunks));
          res.writeHead(200);
          res.end("ok");
        } catch (err) {
          res.writeHead(500);
          res.end(err instanceof Error ? err.message : String(err));
        }
      });
      return;
    }

    res.writeHead(405);
    res.end("Method Not Allowed");
  });

  server.on("upgrade", (req, socket, head) => {
    if (Atomics.load(flags, 0) !== 1 || Atomics.load(flags, 2) === 1) {
      socket.write("HTTP/1.1 503 Service Unavailable\\r\\n\\r\\n");
      socket.destroy();
      return;
    }
    const auth = String(req.headers.authorization || "");
    const gateAuth = String(req.headers["x-pi-env-auth"] || "");
    const token = String(req.headers["x-pi-env-token"] || "");
    const wsKey = String(req.headers["sec-websocket-key"] || "");
    if (!entry.gateSecret || gateAuth !== entry.gateSecret || !entry.vmToken || auth !== "Bearer " + entry.vmToken || !token || !wsKey) {
      socket.write("HTTP/1.1 403 Forbidden\\r\\n\\r\\n");
      socket.destroy();
      return;
    }
    const accept = createHash("sha1").update(wsKey + WS_GUID).digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: " +
        accept +
        "\\r\\n\\r\\n",
    );
    socket.setNoDelay(true);
    socket.on("error", () => {});
    entry.sockets.add(socket);

    const child = spawn(daemonBin, ["serve", "--token", token], { stdio: ["pipe", "pipe", "pipe"] });
    child.on("error", () => {});
    child.stdin.on("error", () => {});
    entry.children.add(child);
    child.stdout.on("data", (chunk) => {
      if (!socket.destroyed) socket.write(encodeServerWsFrame(0x2, chunk));
    });
    child.stderr.on("data", (chunk) => {
      if (!socket.destroyed) socket.write(encodeServerWsFrame(0x1, chunk));
    });
    child.on("close", () => {
      entry.children.delete(child);
      if (!socket.destroyed) {
        socket.write(encodeServerWsFrame(0x8, Buffer.alloc(0)));
        socket.end();
      }
    });

    let buf = head.byteLength > 0 ? Buffer.from(head) : Buffer.alloc(0);
    const parseClientFrames = () => {
      while (buf.byteLength >= 2) {
        const b1 = buf[0] || 0;
        const b2 = buf[1] || 0;
        const opcode = b1 & 0x0f;
        const masked = (b2 & 0x80) !== 0;
        let len = b2 & 0x7f;
        let pos = 2;
        if (len === 126) {
          if (buf.byteLength < 4) return;
          len = buf.readUInt16BE(2);
          pos = 4;
        } else if (len === 127) {
          if (buf.byteLength < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          pos = 10;
        }
        const maskLen = masked ? 4 : 0;
        if (buf.byteLength < pos + maskLen + len) return;
        const payload = Buffer.from(buf.subarray(pos + maskLen, pos + maskLen + len));
        if (masked) {
          for (let i = 0; i < len; i++) {
            payload[i] = (payload[i] || 0) ^ (buf[pos + (i & 3)] || 0);
          }
        }
        buf = buf.subarray(pos + maskLen + len);

        const notRunning = Atomics.load(flags, 0) !== 1;
        const dropNext = Atomics.exchange(flags, 1, 0) === 1;
        const failAll = Atomics.load(flags, 2) === 1;
        const failOnce = Atomics.exchange(flags, 3, 0) === 1;
        if (notRunning || dropNext || failAll || failOnce) {
          try {
            child.kill("SIGKILL");
          } catch {}
          socket.destroy();
          return;
        }

        if (opcode === 0x2) {
          child.stdin.write(payload);
        } else if (opcode === 0x9) {
          socket.write(encodeServerWsFrame(0xa, payload));
        } else if (opcode === 0x8) {
          child.stdin.end();
          socket.end();
          return;
        }
      }
    };

    socket.on("data", (chunk) => {
      buf = buf.byteLength === 0 ? chunk : Buffer.concat([buf, chunk]);
      parseClientFrames();
    });
    socket.on("close", () => {
      entry.sockets.delete(socket);
      try {
        child.stdin.end();
        child.kill("SIGTERM");
      } catch {}
    });
    if (buf.byteLength > 0) parseClientFrames();
  });

  entry.server = server;
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      vms.set(name, entry);
      resolve(server.address().port);
    });
  });
}

parentPort.on("message", async (msg) => {
  if (msg.type === "create") {
    const prev = vms.get(msg.name);
    if (prev) {
      vms.delete(msg.name);
      await closeVmEntry(prev);
    }
    const port = await createVmServer(msg.name, msg.flagsBuffer);
    parentPort.postMessage({ type: "ack", id: msg.id, port });
    return;
  }
  if (msg.type === "auth") {
    const entry = vms.get(msg.name);
    if (entry) {
      if (msg.gateSecret !== undefined) entry.gateSecret = msg.gateSecret;
      if (msg.vmToken !== undefined) entry.vmToken = msg.vmToken;
    }
    parentPort.postMessage({ type: "ack", id: msg.id });
    return;
  }
  if (msg.type === "closeVm") {
    const entry = vms.get(msg.name);
    if (entry) {
      vms.delete(msg.name);
      await closeVmEntry(entry);
    }
    parentPort.postMessage({ type: "ack", id: msg.id });
    return;
  }
  if (msg.type === "closeAll") {
    const list = [...vms.values()];
    vms.clear();
    await Promise.all(list.map(closeVmEntry));
    parentPort.postMessage({ type: "ack", id: msg.id });
  }
});

parentPort.postMessage({ type: "workerReady" });
`;

interface FakeVmState {
  readonly name: string;
  readonly rootDir: string;
  readonly workspaceRoot: string;
  readonly homeDir: string;
  readonly flags: Int32Array;
  readonly baseUrl: string;
  readonly files: Map<string, Uint8Array>;
  readonly syncAuth: (patch: { gateSecret?: string | undefined; vmToken?: string | undefined }) => Promise<void>;
  egressPolicy: "integrations" | "all";
  gateSecret?: string | undefined;
  vmToken?: string | undefined;
  daemonPath?: string | undefined;
  egressInstalled: boolean;
  toolchainState: "ready" | "present" | "missing";
}

const { cloud, client } = vi.hoisted(() => {
  const vms = new Map<string, FakeVmState>();
  let sharedWorker: Worker | undefined;
  let sharedWorkerReady: Promise<Worker> | undefined;
  const pendingAcks = new Map<number, (msg: { port?: number }) => void>();
  let nextAckId = 1;

  const ensureSharedWorker = (): Promise<Worker> => {
    if (sharedWorkerReady) return sharedWorkerReady;
    const worker = new Worker(FAKE_VM_GATEWAY_WORKER_JS, {
      eval: true,
      workerData: { daemonBin: localDaemon() },
    });
    worker.unref();
    sharedWorker = worker;
    sharedWorkerReady = new Promise<Worker>((resolve, reject) => {
      worker.on("message", (msg: { type?: string; id?: number; port?: number }) => {
        if (msg.type === "workerReady") {
          resolve(worker);
          return;
        }
        if (msg.type === "ack" && typeof msg.id === "number") {
          const done = pendingAcks.get(msg.id);
          if (done) {
            pendingAcks.delete(msg.id);
            done(msg);
          }
        }
      });
      worker.on("exit", () => {
        if (sharedWorker === worker) {
          sharedWorker = undefined;
          sharedWorkerReady = undefined;
        }
        for (const done of pendingAcks.values()) done({});
        pendingAcks.clear();
      });
      worker.once("error", reject);
    });
    return sharedWorkerReady;
  };

  const rpcWorker = async (payload: Record<string, unknown>): Promise<{ port?: number }> => {
    const worker = await ensureSharedWorker();
    const id = nextAckId++;
    return await new Promise<{ port?: number }>((resolve) => {
      pendingAcks.set(id, resolve);
      worker.postMessage({ ...payload, id });
    });
  };

  const applyFailAll = (val: boolean) => {
    for (const st of vms.values()) {
      Atomics.store(st.flags, 2, val ? 1 : 0);
    }
  };

  let failGatewayAlwaysValue = false;

  const cloud = {
    status: new Map<string, string>(),
    made: [] as string[],
    uploads: [] as string[],
    downloads: [] as string[],
    egressCalls: [] as { name: string; command: string }[],
    egressPolicies: [] as { name: string; policy: string }[],
    toolchainInstalls: [] as string[],
    skillsSyncs: [] as { name: string; remoteDir: string }[],
    restores: [] as { name: string; remoteDir: string }[],
    sshCommands: [] as { name: string; command: string }[],
    defaultToolchainState: "ready" as "ready" | "present" | "missing",
    defaultEgressInstalled: false,
    pauseFails: false,
    failEgress: false,
    failWriteFile: false,
    failSnapshot: false,
    get failGatewayAlways(): boolean {
      return failGatewayAlwaysValue;
    },
    set failGatewayAlways(val: boolean) {
      failGatewayAlwaysValue = val;
      applyFailAll(val);
    },
    vmState(name: string): FakeVmState | undefined {
      return vms.get(name);
    },
    setVmStatus(name: string, nextStatus: string | undefined): void {
      if (nextStatus === undefined) cloud.status.delete(name);
      else cloud.status.set(name, nextStatus);
      const st = vms.get(name);
      if (st) {
        Atomics.store(st.flags, 0, nextStatus === "running" ? 1 : 0);
        if (nextStatus !== "running") {
          Atomics.store(st.flags, 1, 1);
        }
      }
    },
    async cleanupAll(): Promise<void> {
      if (sharedWorker) {
        await rpcWorker({ type: "closeAll" });
      }
      for (const st of vms.values()) {
        rmSync(st.rootDir, { recursive: true, force: true });
      }
      vms.clear();
    },
    async shutdownWorker(): Promise<void> {
      const w = sharedWorker;
      sharedWorker = undefined;
      sharedWorkerReady = undefined;
      if (w) await w.terminate();
    },
    reset(): void {
      cloud.status.clear();
      for (const list of [
        cloud.made,
        cloud.uploads,
        cloud.downloads,
        cloud.egressCalls,
        cloud.egressPolicies,
        cloud.toolchainInstalls,
        cloud.skillsSyncs,
        cloud.restores,
        cloud.sshCommands,
      ]) {
        list.length = 0;
      }
      cloud.defaultToolchainState = "ready";
      cloud.defaultEgressInstalled = false;
      cloud.pauseFails = false;
      cloud.failEgress = false;
      cloud.failWriteFile = false;
      cloud.failSnapshot = false;
      failGatewayAlwaysValue = false;
    },
  };

  const missing = async () => {
    const { ExeAPIError } = await vi.importActual<typeof import("@exedev/sdk")>("@exedev/sdk");
    return new ExeAPIError("ls", 404, "VM not found");
  };

  const running = async (name: string) => {
    if (cloud.status.get(name) !== "running") throw await missing();
  };

  const startLoopbackGateway = async (name: string, egressPolicy: "integrations" | "all"): Promise<FakeVmState> => {
    const rootDir = mkdtempSync(join(tmpdir(), `srv-demos-fake-vm-${name}-`));
    const workspaceRoot = join(rootDir, "workspace");
    const homeDir = join(rootDir, "home");
    mkdirSync(homeDir, { recursive: true });

    const flagsBuffer = new SharedArrayBuffer(16);
    const flags = new Int32Array(flagsBuffer);
    Atomics.store(flags, 0, 1);
    Atomics.store(flags, 2, failGatewayAlwaysValue ? 1 : 0);

    const { port = 0 } = await rpcWorker({ type: "create", name, flagsBuffer });

    const syncAuth = async (patch: { gateSecret?: string | undefined; vmToken?: string | undefined }) => {
      await rpcWorker({
        type: "auth",
        name,
        ...(patch.gateSecret !== undefined ? { gateSecret: patch.gateSecret } : {}),
        ...(patch.vmToken !== undefined ? { vmToken: patch.vmToken } : {}),
      });
    };

    const state: FakeVmState = {
      name,
      rootDir,
      workspaceRoot,
      homeDir,
      flags,
      baseUrl: `http://127.0.0.1:${port}`,
      files: new Map<string, Uint8Array>(),
      syncAuth,
      egressPolicy,
      egressInstalled: cloud.defaultEgressInstalled,
      toolchainState: cloud.defaultToolchainState,
    };

    vms.set(name, state);
    return state;
  };

  const unquote = (raw: string): string => raw.replace(/^'|'$/g, "").replace(/'\\''/g, "'");

  const machine = (name: string) => ({
    name,
    get httpsUrl() {
      return vms.get(name)?.baseUrl;
    },
    get info() {
      return {
        name,
        tags: [],
        status: cloud.status.get(name),
        egressPolicy: vms.get(name)?.egressPolicy,
        httpsUrl: vms.get(name)?.baseUrl,
      };
    },
    async refresh() {
      if (!cloud.status.has(name)) throw await missing();
      return this;
    },
    async resume() {
      if (cloud.status.get(name) !== "paused") throw new Error("not paused");
      cloud.status.set(name, "running");
      const st = vms.get(name);
      if (st) {
        Atomics.store(st.flags, 0, 1);
        Atomics.store(st.flags, 1, 0);
      }
    },
    async pause() {
      if (cloud.pauseFails) throw new Error("exe.dev is not answering");
      cloud.status.set(name, "paused");
      const st = vms.get(name);
      if (st) Atomics.store(st.flags, 0, 0);
    },
    async waitUntilReady() {
      return this;
    },
    async rm() {
      cloud.status.delete(name);
      const st = vms.get(name);
      if (st) Atomics.store(st.flags, 0, 0);
    },
    async cp({ name: copy, ...rest }: { name: string; egress?: "integrations" | "all" }) {
      return await make(copy, `copy of ${name} ${JSON.stringify(rest)}`, rest.egress ?? "integrations");
    },
    async egress(policy?: "integrations" | "all") {
      await running(name);
      const st = vms.get(name);
      if (policy && st) {
        st.egressPolicy = policy;
        cloud.egressPolicies.push({ name, policy });
      }
      return { egress_policy: st?.egressPolicy ?? "integrations" };
    },
    async sharePort(_port?: string) {
      await running(name);
      return {};
    },
    async writeFile(remotePath: string, data: string | Uint8Array) {
      await running(name);
      if (cloud.failWriteFile) throw new Error(`Remote writeFile failed for ${remotePath}`);
      const st = vms.get(name);
      if (!st) throw await missing();
      const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
      st.files.set(remotePath, bytes);
    },
    async ssh(command: string) {
      await running(name);
      const st = vms.get(name);
      if (!st) throw await missing();
      cloud.sshCommands.push({ name, command });

      if (command.includes("test -w /workspace")) {
        mkdirSync(st.workspaceRoot, { recursive: true });
        return {
          exitCode: 0,
          stdout: `${st.workspaceRoot}\n`,
          stderr: "",
          stdoutBytes: Buffer.from(`${st.workspaceRoot}\n`),
          stderrBytes: Buffer.alloc(0),
          captured: true,
        };
      }

      if (command.includes(COMPUTER_READY_MARKER) && command.includes("echo missing")) {
        const out = `${st.toolchainState}\n`;
        return { exitCode: 0, stdout: out, stderr: "", stdoutBytes: Buffer.from(out), stderrBytes: Buffer.alloc(0), captured: true };
      }
      if (command.includes("apt-get install") && command.includes("pymupdf")) {
        cloud.toolchainInstalls.push(name);
        st.toolchainState = "ready";
        return {
          exitCode: 0,
          stdout: "installed\n",
          stderr: "",
          stdoutBytes: Buffer.from("installed\n"),
          stderrBytes: Buffer.alloc(0),
          captured: true,
        };
      }
      if (command.includes(COMPUTER_READY_MARKER) && command.includes("printf 'ready")) {
        st.toolchainState = "ready";
        return { exitCode: 0, stdout: "", stderr: "", stdoutBytes: Buffer.alloc(0), stderrBytes: Buffer.alloc(0), captured: true };
      }

      if (command.includes(EGRESS_SCRIPT_REMOTE_PATH) && command.includes("echo missing")) {
        const out = st.egressInstalled ? "present\n" : "missing\n";
        return { exitCode: 0, stdout: out, stderr: "", stdoutBytes: Buffer.from(out), stderrBytes: Buffer.alloc(0), captured: true };
      }
      if (command.includes(EGRESS_SCRIPT_REMOTE_PATH) && command.includes("mv -f")) {
        st.egressInstalled = true;
        return { exitCode: 0, stdout: "", stderr: "", stdoutBytes: Buffer.alloc(0), stderrBytes: Buffer.alloc(0), captured: true };
      }
      if (command.includes(EGRESS_SCRIPT_REMOTE_PATH) && command.includes("--vm")) {
        cloud.egressCalls.push({ name, command });
        if (cloud.failEgress) {
          return {
            exitCode: 1,
            stdout: "",
            stderr: "iptables permission denied",
            stdoutBytes: Buffer.alloc(0),
            stderrBytes: Buffer.from("iptables permission denied"),
            captured: true,
          };
        }
        return {
          exitCode: 0,
          stdout: "VM egress restricted\n",
          stderr: "",
          stdoutBytes: Buffer.from("VM egress restricted\n"),
          stderrBytes: Buffer.alloc(0),
          captured: true,
        };
      }

      if (command.includes('uname -m && printf "%s\\n" "$HOME"')) {
        const out = `x86_64\n${st.homeDir}\n`;
        return { exitCode: 0, stdout: out, stderr: "", stdoutBytes: Buffer.from(out), stderrBytes: Buffer.alloc(0), captured: true };
      }

      if (command.includes("/usr/local/bin/pi-env") && command.includes("echo missing")) {
        const out = st.daemonPath ? `${st.daemonPath}\n` : "missing\n";
        return { exitCode: 0, stdout: out, stderr: "", stdoutBytes: Buffer.from(out), stderrBytes: Buffer.alloc(0), captured: true };
      }
      if (command.includes("gunzip -c") && command.includes("pi-env-")) {
        st.daemonPath = localDaemon();
        return { exitCode: 0, stdout: "", stderr: "", stdoutBytes: Buffer.alloc(0), stderrBytes: Buffer.alloc(0), captured: true };
      }

      if (command.includes("/healthz")) {
        const m = /X-Pi-Env-Auth:\s*([a-f0-9]+)/.exec(command);
        const reqSecret = m?.[1];
        if (st.gateSecret && reqSecret === st.gateSecret) {
          const tag = createHash("sha256").update(st.gateSecret).digest("hex").slice(0, 16);
          return { exitCode: 0, stdout: tag, stderr: "", stdoutBytes: Buffer.from(tag), stderrBytes: Buffer.alloc(0), captured: true };
        }
        return {
          exitCode: 7,
          stdout: "",
          stderr: "connection refused",
          stdoutBytes: Buffer.alloc(0),
          stderrBytes: Buffer.from("connection refused"),
          captured: true,
        };
      }
      if (command.includes("pi-env-gate.py") && command.includes("--daemon")) {
        const m = /PI_ENV_GATE_SECRET=('[^']*'|\S+)/.exec(command);
        st.gateSecret = m?.[1] ? unquote(m[1]) : undefined;
        await st.syncAuth({ gateSecret: st.gateSecret ?? "" });
        return { exitCode: 0, stdout: "", stderr: "", stdoutBytes: Buffer.alloc(0), stderrBytes: Buffer.alloc(0), captured: true };
      }

      if (command.startsWith("mkdir -p ") && command.includes("/.agents/skills")) {
        const m = /mkdir -p ('[^']*'|\S+)\/outputs/.exec(command);
        const botDir = m?.[1] ? unquote(m[1]) : undefined;
        if (botDir) {
          mkdirSync(join(botDir, "outputs"), { recursive: true });
          mkdirSync(join(botDir, "inputs"), { recursive: true });
          mkdirSync(join(botDir, ".agents", "skills"), { recursive: true });
        }
        return { exitCode: 0, stdout: "", stderr: "", stdoutBytes: Buffer.alloc(0), stderrBytes: Buffer.alloc(0), captured: true };
      }

      if (command.includes("tar -xzf ")) {
        const tmpMatch = /tar -xzf ('[^']*'|\S+) -C ('[^']*'|\S+)/.exec(command);
        const remoteTmp = tmpMatch?.[1] ? unquote(tmpMatch[1]) : "";
        const destDir = tmpMatch?.[2] ? unquote(tmpMatch[2]) : "";
        const payload = st.files.get(remoteTmp);
        if (!payload) {
          return {
            exitCode: 1,
            stdout: "",
            stderr: `missing archive ${remoteTmp}`,
            stdoutBytes: Buffer.alloc(0),
            stderrBytes: Buffer.from(`missing archive ${remoteTmp}`),
            captured: true,
          };
        }
        if (command.startsWith("rm -rf ")) {
          rmSync(destDir, { recursive: true, force: true });
        }
        mkdirSync(destDir, { recursive: true });
        const localTar = join(st.rootDir, "upload.tar.gz");
        writeFileSync(localTar, payload);
        const res = spawnSync("tar", ["-xzf", localTar, "-C", destDir]);
        rmSync(localTar, { force: true });
        st.files.delete(remoteTmp);
        if (destDir.endsWith("/.agents/skills")) {
          cloud.skillsSyncs.push({ name, remoteDir: destDir });
        } else if (remoteTmp.includes(".demos-restore-")) {
          cloud.restores.push({ name, remoteDir: destDir });
        }
        return {
          exitCode: res.status ?? 1,
          stdout: res.stdout?.toString("utf8") ?? "",
          stderr: res.stderr?.toString("utf8") ?? "",
          stdoutBytes: res.stdout ? Buffer.from(res.stdout) : Buffer.alloc(0),
          stderrBytes: res.stderr ? Buffer.from(res.stderr) : Buffer.alloc(0),
          captured: true,
        };
      }

      if (command.includes("tar --null -czf -")) {
        if (cloud.failSnapshot) {
          return {
            exitCode: 1,
            stdout: "",
            stderr: "snapshot tar I/O error",
            stdoutBytes: Buffer.alloc(0),
            stderrBytes: Buffer.from("snapshot tar I/O error"),
            captured: true,
          };
        }
        const res = spawnSync("/bin/sh", ["-c", command], { maxBuffer: 64 * 1024 * 1024 });
        const outBytes = res.stdout ? Buffer.from(res.stdout) : Buffer.alloc(0);
        const errBytes = res.stderr ? Buffer.from(res.stderr) : Buffer.alloc(0);
        return {
          exitCode: res.status ?? 1,
          stdout: outBytes.toString("utf8"),
          stderr: errBytes.toString("utf8"),
          stdoutBytes: outBytes,
          stderrBytes: errBytes,
          captured: true,
        };
      }

      return { exitCode: 0, stdout: "", stderr: "", stdoutBytes: Buffer.alloc(0), stderrBytes: Buffer.alloc(0), captured: true };
    },
    async upload(_local: string, remote: string) {
      await running(name);
      cloud.uploads.push(`${name} ${remote}`);
    },
    async download(remote: string, _local: string) {
      await running(name);
      cloud.downloads.push(`${name} ${remote}`);
    },
  });

  const make = async (name: string, how: string, egressPolicy: "integrations" | "all") => {
    if (cloud.status.has(name)) throw new Error("name taken");
    const prev = vms.get(name);
    if (prev) {
      await rpcWorker({ type: "closeVm", name });
      rmSync(prev.rootDir, { recursive: true, force: true });
      vms.delete(name);
    }
    cloud.status.set(name, "running");
    cloud.made.push(how);
    await startLoopbackGateway(name, egressPolicy);
    return machine(name);
  };

  const client = {
    vm: machine,
    new: async ({ name, ...rest }: { name: string; egress?: "integrations" | "all" }) =>
      await make(name, `new ${JSON.stringify(rest)}`, rest.egress ?? "integrations"),
    exec: async (command: string) => {
      const [verb, name = ""] = command.split(" ");
      if (verb === "start" && cloud.status.get(name) === "stopped") {
        cloud.status.set(name, "running");
        const st = vms.get(name);
        if (st) {
          Atomics.store(st.flags, 0, 1);
          Atomics.store(st.flags, 1, 0);
        }
      }
    },
    sshKeyRemove: async (_label: string) => ({}),
    sshKeyGenerateApiKey: async ({ vm: vmName }: { vm?: string }) => {
      const token = `tok-${vmName ?? "vm"}-${Math.random().toString(16).slice(2, 10)}`;
      const st = vmName ? vms.get(vmName) : undefined;
      if (st) {
        st.vmToken = token;
        await st.syncAuth({ vmToken: token });
      }
      return { token, expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString() };
    },
  };

  return { cloud, client };
});

vi.mock("@exedev/sdk", async (original) => ({ ...(await original<typeof import("@exedev/sdk")>()), exedev: () => client }));

const FIVE_MINUTES = 5 * 60_000;

const open = (options: object = {}) => openServer(obey, { dataDir: makeDataDir(), exeToken: "test", exePool: "pool", ...options });

const run = (server: DemosServer, ownerId: string, botId: string, command = "true", context = BACKGROUND_CONTEXT, options = {}) =>
  server.engine.vmPool.resolveEnv({ ownerId, botId }).exec(command, options, context);

beforeEach(() => cloud.reset());
afterEach(async () => {
  vi.useRealTimers();
  await cloud.cleanupAll();
});
afterAll(async () => {
  await cloud.shutdownWorker();
});

describe("an owner's cloud computer", () => {
  it("is copied from the site's base when there is one, defaulting to restricted egress", async () => {
    await run(await open({ exeBaseVm: "base-preview" }), "alice", "demos");
    await run(await open(), "alice", "demos");
    expect(cloud.made).toEqual([
      'copy of base-preview {"pool":"pool","egress":"integrations"}',
      'new {"pool":"pool","egress":"integrations","no-email":true}',
    ]);
    expect(cloud.egressCalls).toHaveLength(2);
    expect(cloud.egressCalls.every((entry) => entry.command.includes(`${EGRESS_SCRIPT_REMOTE_PATH} --vm`))).toBe(true);
  });

  it("is one for all of the owner's Bots, each isolated in its own /workspace/bots/<botId> folder", async () => {
    const server = await open();
    const bots = ["demos", "writer", "写作", "编辑"];
    const cwds: string[] = [];
    const results = await Promise.all(
      bots.map(async (botId) => {
        let out = "";
        const res = await run(server, "alice", botId, "pwd", BACKGROUND_CONTEXT, {
          onOutput: (text: string) => {
            out += text;
          },
        });
        cwds.push(out.trim());
        return res;
      }),
    );
    expect(results.every((result) => result.ok)).toBe(true);
    expect(cloud.made).toHaveLength(1);
    expect(new Set(cwds).size).toBe(bots.length);
    expect(cwds.join("\n")).toContain("/workspace/bots/writer");
    expect(cwds.join("\n")).toContain("/workspace/bots/demos");

    const writerEnv = server.engine.vmPool.resolveEnv({ ownerId: "alice", botId: "writer" });
    expect((await writerEnv.writeFile("outputs/secret.txt", "writer-only", BACKGROUND_CONTEXT)).ok).toBe(true);
    const demosEnv = server.engine.vmPool.resolveEnv({ ownerId: "alice", botId: "demos" });
    const escapedRel = await demosEnv.readTextFile("../writer/outputs/secret.txt", BACKGROUND_CONTEXT);
    expect(escapedRel).toMatchObject({ ok: false, error: { code: "permission_denied" } });
    const escapedAbs = await demosEnv.readTextFile("/workspace/bots/writer/outputs/secret.txt", BACKGROUND_CONTEXT);
    expect(escapedAbs).toMatchObject({ ok: false, error: { code: "permission_denied" } });

    let bobCwd = "";
    const bobRes = await run(server, "bob", "demos", "pwd", BACKGROUND_CONTEXT, {
      onOutput: (text: string) => {
        bobCwd += text;
      },
    });
    expect(bobRes.ok).toBe(true);
    expect(cloud.made).toHaveLength(2);
    expect(bobCwd.trim()).not.toBe(cwds[0]);
  });

  it("executes write -> bash -> read on a single remote disk with zero full-directory upload/download", async () => {
    const server = await open();
    const env = server.engine.vmPool.resolveEnv({ ownerId: "alice", botId: "demos" });

    expect((await env.writeFile("outputs/notes.txt", "line-1\n", BACKGROUND_CONTEXT)).ok).toBe(true);
    let stdout = "";
    const execRes = await env.exec(
      "printf 'line-2\\n' >> outputs/notes.txt && cat outputs/notes.txt",
      {
        onOutput: (text) => {
          stdout += text;
        },
      },
      BACKGROUND_CONTEXT,
    );
    expect(execRes).toMatchObject({ ok: true, value: { exitCode: 0 } });
    expect(stdout).toBe("line-1\nline-2\n");

    const readRel = await env.readTextFile("outputs/notes.txt", BACKGROUND_CONTEXT);
    expect(readRel).toEqual({ ok: true, value: "line-1\nline-2\n" });

    const readVirtual = await env.readTextFile("/workspace/bots/demos/outputs/notes.txt", BACKGROUND_CONTEXT);
    expect(readVirtual).toEqual({ ok: true, value: "line-1\nline-2\n" });

    const readDirect = await server.engine.vmPool.readWorkspaceFileAsync({ ownerId: "alice", botId: "demos" }, "outputs/notes.txt");
    expect(Buffer.from(readDirect).toString("utf8")).toBe("line-1\nline-2\n");

    expect(cloud.uploads).toEqual([]);
    expect(cloud.downloads).toEqual([]);
  });

  it("reads remote bash-created, overwritten, and deleted artifacts consistently through synchronous readWorkspaceFile and writeWorkspaceFile", async () => {
    const server = await open();
    const scope = { ownerId: "alice", botId: "demos" };
    const localWs = server.engine.vmPool.botWorkspaceDir("alice", "demos");

    const created = await run(server, "alice", "demos", "printf '\\211PNG-slide-v1' > outputs/slide-01.png");
    expect(created).toMatchObject({ ok: true, value: { exitCode: 0 } });
    expect(existsSync(join(localWs, "outputs", "slide-01.png"))).toBe(false);

    const v1Bytes = server.engine.vmPool.readWorkspaceFile(scope, "outputs/slide-01.png");
    expect(Buffer.from(v1Bytes).toString("latin1")).toBe("\x89PNG-slide-v1");

    const virtualRead = server.engine.vmPool.readWorkspaceFile(scope, "/workspace/bots/demos/outputs/slide-01.png");
    expect(Buffer.from(virtualRead).toString("latin1")).toBe("\x89PNG-slide-v1");

    expect((await run(server, "alice", "demos", "printf '\\211PNG-slide-v2-updated' > outputs/slide-01.png")).ok).toBe(true);
    const v2Bytes = server.engine.vmPool.readWorkspaceFile(scope, "outputs/slide-01.png");
    expect(Buffer.from(v2Bytes).toString("latin1")).toBe("\x89PNG-slide-v2-updated");

    expect((await run(server, "alice", "demos", "rm -f outputs/slide-01.png")).ok).toBe(true);
    expect(() => server.engine.vmPool.readWorkspaceFile(scope, "outputs/slide-01.png")).toThrow(/not found/i);

    expect(() => server.engine.vmPool.readWorkspaceFile(scope, "../writer/outputs/secret.txt")).toThrow(/Outside this Bot's workspace/);

    server.engine.vmPool.writeWorkspaceFile(scope, "inputs/sync-live.txt", "written-synchronously-to-remote");
    let bashSaw = "";
    const sawRes = await run(server, "alice", "demos", "cat inputs/sync-live.txt", BACKGROUND_CONTEXT, {
      onOutput: (text: string) => {
        bashSaw += text;
      },
    });
    expect(sawRes).toMatchObject({ ok: true, value: { exitCode: 0 } });
    expect(bashSaw).toBe("written-synchronously-to-remote");

    expect(cloud.uploads).toEqual([]);
    expect(cloud.downloads).toEqual([]);
  });

  it("reads bash-created artifacts through synchronous readWorkspaceFile even after the VM pauses", async () => {
    const dataDir = makeDataDir();
    const scope = { ownerId: "alice", botId: "demos" };
    const first = await open({ dataDir });
    const localWs = first.engine.vmPool.botWorkspaceDir("alice", "demos");

    expect((await run(first, "alice", "demos", "printf 'saved-before-pause' > outputs/recap-slide.bin")).ok).toBe(true);
    expect(existsSync(join(localWs, "outputs", "recap-slide.bin"))).toBe(false);
    await closeServer(first);
    expect([...cloud.status.values()]).toEqual(["paused"]);

    const second = await open({ dataDir });
    const loaded = second.engine.vmPool.readWorkspaceFile(scope, "outputs/recap-slide.bin");
    expect(Buffer.from(loaded).toString("utf8")).toBe("saved-before-pause");
  });

  it("keeps host writeWorkspaceFile/readWorkspaceFile consistent with remote disk and surfaces transfer errors without swallowing", async () => {
    const server = await open();
    const scope = { ownerId: "alice", botId: "demos" };

    await server.engine.vmPool.writeWorkspaceFileAsync(scope, "inputs/deck.txt", "slide-deck-content");
    let bashRead = "";
    const execRes = await run(
      server,
      "alice",
      "demos",
      "cat inputs/deck.txt && printf 'rendered-ok' > outputs/out.bin",
      BACKGROUND_CONTEXT,
      {
        onOutput: (text: string) => {
          bashRead += text;
        },
      },
    );
    expect(execRes).toMatchObject({ ok: true, value: { exitCode: 0 } });
    expect(bashRead).toBe("slide-deck-content");

    const outBytes = await server.engine.vmPool.readWorkspaceFileAsync(scope, "outputs/out.bin");
    expect(Buffer.from(outBytes).toString("utf8")).toBe("rendered-ok");

    server.engine.vmPool.writeWorkspaceFile(scope, "inputs/extra.txt", "from-sync-stage");
    const env = server.engine.vmPool.resolveEnv(scope);
    expect(await env.readTextFile("inputs/extra.txt", BACKGROUND_CONTEXT)).toEqual({ ok: true, value: "from-sync-stage" });

    await expect(server.engine.vmPool.readWorkspaceFileAsync(scope, "outputs/does-not-exist.bin")).rejects.toThrow();

    cloud.failSnapshot = true;
    await expect(server.engine.vmPool.saveWorkspaceSnapshot("alice", "demos")).rejects.toThrow(/snapshot/i);
    cloud.failSnapshot = false;

    cloud.failGatewayAlways = true;
    expect(() => server.engine.vmPool.readWorkspaceFile(scope, "outputs/out.bin")).toThrow(/503|failed/i);
    expect(() => server.engine.vmPool.writeWorkspaceFile(scope, "inputs/sync-fail.txt", "cannot-lose-this")).toThrow(/503|failed/i);
    await expect(server.engine.vmPool.writeWorkspaceFileAsync(scope, "inputs/async-fail.txt", "nope")).rejects.toThrow();

    const asleepScope = { ownerId: "dave", botId: "demos" };
    server.engine.vmPool.writeWorkspaceFile(asleepScope, "inputs/queued-fail.txt", "must-not-drop");
    await expect(server.engine.vmPool.flushWorkspaceWrites(asleepScope)).rejects.toThrow();

    server.engine.vmPool.writeWorkspaceFile(asleepScope, "inputs/queued-fail-2.txt", "must-not-drop-2");
    const daveEnv = server.engine.vmPool.resolveEnv(asleepScope);
    const envAfterFail = await daveEnv.readTextFile("inputs/queued-fail-2.txt", BACKGROUND_CONTEXT);
    expect(envAfterFail.ok).toBe(false);
    cloud.failGatewayAlways = false;
  });

  it("syncs built-in and custom skills only when content signature changes and filters AppleDouble ._* junk", async () => {
    const server = await open();
    const localWs = server.engine.vmPool.botWorkspaceDir("alice", "demos");
    writeFileSync(join(localWs, ".agents", "skills", "._junk-appledouble.md"), "junk", "utf8");
    writeFileSync(join(localWs, ".agents", "skills", ".DS_Store"), "ds", "utf8");

    const env = server.engine.vmPool.resolveEnv({ ownerId: "alice", botId: "demos" });
    expect((await run(server, "alice", "demos", "test -f .agents/skills/writing/SKILL.md")).ok).toBe(true);
    expect(cloud.skillsSyncs).toHaveLength(1);

    expect(await env.exists(".agents/skills/._junk-appledouble.md", BACKGROUND_CONTEXT)).toEqual({ ok: true, value: false });
    expect(await env.exists(".agents/skills/.DS_Store", BACKGROUND_CONTEXT)).toEqual({ ok: true, value: false });

    expect((await run(server, "alice", "demos", "true")).ok).toBe(true);
    expect(cloud.skillsSyncs).toHaveLength(1);

    server.engine.vmPool.writeCustomSkillToWorkspace("alice", "demos", "editorial-check", "# Editorial Check\nAlways verify sources.");
    const skillText = await env.readTextFile(".agents/skills/editorial-check/SKILL.md", BACKGROUND_CONTEXT);
    expect(skillText).toEqual({ ok: true, value: "# Editorial Check\nAlways verify sources." });
    expect(cloud.skillsSyncs).toHaveLength(2);
  });

  it("filters caches and ._* files in portable snapshots and restores workspace on VM replacement", async () => {
    const server = await open();
    const vmPool = server.engine.vmPool;

    expect(vmPool.shouldSkipSnapshotPath("node_modules/pkg/index.js")).toBe(true);
    expect(vmPool.shouldSkipSnapshotPath(".cache/pip/wheel.whl")).toBe(true);
    expect(vmPool.shouldSkipSnapshotPath("__pycache__/mod.cpython-312.pyc")).toBe(true);
    expect(vmPool.shouldSkipSnapshotPath("outputs/debug.log")).toBe(true);
    expect(vmPool.shouldSkipSnapshotPath("outputs/._slide-01.png")).toBe(true);
    expect(vmPool.shouldSkipSnapshotPath(".DS_Store")).toBe(true);
    expect(vmPool.shouldSkipSnapshotPath(".browser-profiles/default/Cache/data_0")).toBe(true);
    expect(vmPool.shouldSkipSnapshotPath("outputs/final-report.md")).toBe(false);
    expect(vmPool.shouldSkipSnapshotPath("inputs/slides.pdf")).toBe(false);

    const env = vmPool.resolveEnv({ ownerId: "alice", botId: "demos" });
    expect((await env.writeFile("outputs/keep.md", "# Important Work\n", BACKGROUND_CONTEXT)).ok).toBe(true);
    expect((await env.writeFile("node_modules/foo/index.js", "ignored", BACKGROUND_CONTEXT)).ok).toBe(true);
    expect((await env.writeFile(".cache/blob.tmp", "ignored", BACKGROUND_CONTEXT)).ok).toBe(true);
    expect((await env.writeFile("outputs/._appledouble.md", "ignored", BACKGROUND_CONTEXT)).ok).toBe(true);
    expect((await env.writeFile("outputs/trace.log", "ignored", BACKGROUND_CONTEXT)).ok).toBe(true);

    expect(await vmPool.saveWorkspaceSnapshot("alice", "demos")).toBe(true);
    expect(existsSync(vmPool.snapshotArchivePath("alice", "demos"))).toBe(true);

    const [oldVmName = ""] = cloud.status.keys();
    cloud.setVmStatus(oldVmName, undefined);
    expect(await run(server, "alice", "demos")).toMatchObject({ ok: false });

    const restored = await env.readTextFile("outputs/keep.md", BACKGROUND_CONTEXT);
    expect(restored).toEqual({ ok: true, value: "# Important Work\n" });
    expect(cloud.made).toHaveLength(2);
    expect(cloud.restores).toHaveLength(1);

    expect(await env.exists("node_modules/foo/index.js", BACKGROUND_CONTEXT)).toEqual({ ok: true, value: false });
    expect(await env.exists(".cache/blob.tmp", BACKGROUND_CONTEXT)).toEqual({ ok: true, value: false });
    expect(await env.exists("outputs/._appledouble.md", BACKGROUND_CONTEXT)).toEqual({ ok: true, value: false });
    expect(await env.exists("outputs/trace.log", BACKGROUND_CONTEXT)).toEqual({ ok: true, value: false });
  });

  it("redacts vaulted secrets split across streamed chunks on the remote cloud computer", async () => {
    const server = await open();
    server.engine.vault.putSecret("alice", "demos", "API_KEY", "hunter2-secret-value");
    const env = server.engine.vmPool.resolveEnv({ ownerId: "alice", botId: "demos" });
    const parts: string[] = [];
    const command = "printf 'key hunter2-'; sleep 0.15; printf 'secret-value end'; sleep 0.15; printf ' and hunter2-'";
    const result = await env.exec(command, { onOutput: (text) => void parts.push(text) }, BACKGROUND_CONTEXT);
    expect(result).toMatchObject({ ok: true, value: { exitCode: 0 } });
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join("")).toBe("key [redacted] end and hunter2-");
  });

  it("self-checks PDF toolchain on init, performs one-time idempotent install when missing, and re-tightens egress", async () => {
    cloud.defaultToolchainState = "missing";
    const dataDir = makeDataDir();
    const first = await open({ dataDir });
    expect(await run(first, "alice", "demos")).toMatchObject({ ok: true });
    expect(cloud.toolchainInstalls).toHaveLength(1);
    expect(cloud.egressPolicies.map((p) => p.policy)).toEqual(["all", "integrations"]);
    expect(cloud.egressCalls).toHaveLength(1);
    await closeServer(first);

    const second = await open({ dataDir });
    expect(await run(second, "alice", "demos")).toMatchObject({ ok: true });
    expect(cloud.toolchainInstalls).toHaveLength(1);
  });

  it("fails explicitly when the egress guardrail script returns non-zero", async () => {
    cloud.failEgress = true;
    const server = await open();
    const result = await run(server, "alice", "demos");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toMatch(/egress guardrail/i);
    }
  });

  it("is the same one after the host restarts and skips redundant skills sync when unchanged", async () => {
    const dataDir = makeDataDir();
    const before = await open({ dataDir });
    await run(before, "alice", "demos");
    expect(cloud.skillsSyncs).toHaveLength(1);
    await closeServer(before);
    expect([...cloud.status.values()]).toEqual(["paused"]);

    const after = await open({ dataDir });
    expect(await run(after, "alice", "demos")).toMatchObject({ ok: true });
    expect(cloud.made).toHaveLength(1);
    expect(cloud.skillsSyncs).toHaveLength(1);
    expect([...cloud.status.values()]).toEqual(["running"]);
  });

  it("starts again when it was stopped, and is replaced when it is gone", async () => {
    const server = await open();
    await run(server, "alice", "demos");
    const [name = ""] = cloud.status.keys();

    cloud.setVmStatus(name, "stopped");
    expect(await run(server, "alice", "demos")).toMatchObject({ ok: false });
    expect(await run(server, "alice", "demos")).toMatchObject({ ok: true });
    expect(cloud.made).toHaveLength(1);

    cloud.setVmStatus(name, undefined);
    expect(await run(server, "alice", "demos")).toMatchObject({ ok: false });
    expect(await run(server, "alice", "demos")).toMatchObject({ ok: true });
    expect(cloud.made).toHaveLength(2);
  });

  it("pauses after five idle minutes, but not under a running command", async () => {
    const server = await open();
    await run(server, "alice", "demos");
    const status = () => [...cloud.status.values()];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const stop = new AbortController();
    let started = false;
    const long = run(server, "alice", "writer", "echo started; sleep 30", withAbortSignal(stop.signal, BACKGROUND_CONTEXT), {
      onOutput: (text: string) => {
        if (text.includes("started")) started = true;
      },
    });
    await vi.waitFor(() => expect(started).toBe(true));
    await run(server, "alice", "demos");
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES * 2);
    expect(status()).toEqual(["running"]);

    stop.abort();
    expect(await long).toMatchObject({ ok: false, error: { code: "aborted" } });
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES - 1000);
    expect(status()).toEqual(["running"]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(status()).toEqual(["paused"]);

    expect(await run(server, "alice", "demos")).toMatchObject({ ok: true });
    expect(cloud.made).toHaveLength(1);
  });

  it("is kept when it cannot be paused, and paused later, also by the next host", async () => {
    const dataDir = makeDataDir();
    const before = await open({ dataDir });
    await run(before, "alice", "demos");
    cloud.pauseFails = true;
    await closeServer(before);
    expect([...cloud.status.values()]).toEqual(["running"]);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await open({ dataDir });
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES + 1000);
    expect([...cloud.status.values()]).toEqual(["running"]);
    cloud.pauseFails = false;
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES + 1000);
    expect([...cloud.status.values()]).toEqual(["paused"]);
  });

  it("ends a command at its time limit", async () => {
    const server = await open();
    const result = await run(server, "alice", "demos", "sleep 30", BACKGROUND_CONTEXT, { timeout: 0.1 });
    expect(result).toMatchObject({ ok: false, error: { code: "timeout" } });
  });

  it("runs nothing for anyone but the owner, or a person who may act for the owner", async () => {
    const server = await open({ actsFor: (asker: string, owner: string) => asker === "carol" && owner === "alice" });
    const members = ["bob", "carol"].map((ownerId) => ({ memberKind: "user" as const, ownerId }));
    const { threadId } = server.threads.create({ ownerId: "alice", title: "Room", members });
    expect(await tell(server, "bob", threadId, "bash", { command: "ls" })).toContain("Only this Bot's owner");
    expect(cloud.made).toEqual([]);
    expect(await tell(server, "carol", threadId, "bash", { command: "ls" })).not.toContain("Only this Bot's owner");
    expect(cloud.made).toHaveLength(1);
  });

  it("generates idempotent VM egress firewall rules blocking metadata, private networks, and unsolicited outbound traffic", () => {
    const scriptPath = join(dirname(fileURLToPath(import.meta.url)), "..", "infra", "restrict-computer-egress.sh");
    const res = spawnSync("bash", [scriptPath, "--vm-print"], { encoding: "utf8" });
    expect(res.status).toBe(0);
    const lines = res.stdout.trim().split("\n");
    expect(lines).toContain("iptables -A DEMOS-VM-EGRESS -o lo -j RETURN");
    expect(lines).toContain("iptables -A DEMOS-VM-EGRESS -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN");
    expect(lines).toContain("iptables -A DEMOS-VM-EGRESS -d 169.254.0.0/16 -j DROP");
    expect(lines).toContain("iptables -A DEMOS-VM-EGRESS -d 10.0.0.0/8 -j DROP");
    expect(lines).toContain("iptables -A DEMOS-VM-EGRESS -d 172.16.0.0/12 -j DROP");
    expect(lines).toContain("iptables -A DEMOS-VM-EGRESS -d 192.168.0.0/16 -j DROP");
    expect(lines).toContain("iptables -A DEMOS-VM-EGRESS -j DROP");
    expect(lines).toContain("iptables -I OUTPUT 1 -j DEMOS-VM-EGRESS");
    const loIdx = lines.indexOf("iptables -A DEMOS-VM-EGRESS -o lo -j RETURN");
    const estIdx = lines.indexOf("iptables -A DEMOS-VM-EGRESS -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN");
    const metaIdx = lines.indexOf("iptables -A DEMOS-VM-EGRESS -d 169.254.0.0/16 -j DROP");
    const dropAllIdx = lines.indexOf("iptables -A DEMOS-VM-EGRESS -j DROP");
    expect(loIdx).toBeLessThan(metaIdx);
    expect(estIdx).toBeLessThan(metaIdx);
    expect(metaIdx).toBeLessThan(dropAllIdx);

    const scratch = mkdtempSync(join(tmpdir(), "srv-demos-egress-mock-"));
    try {
      const logFile = join(scratch, "iptables.log");
      const outputState = join(scratch, "output.state");
      const mockIptables = join(scratch, "mock-iptables");
      writeFileSync(
        mockIptables,
        `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "${logFile}"
if [[ "\${1:-}" == "-S" && "\${2:-}" == "OUTPUT" ]]; then
  cat "${outputState}" 2>/dev/null || true
  exit 0
fi
if [[ "\${1:-}" == "-I" && "\${2:-}" == "OUTPUT" ]]; then
  printf '%s\\n' "-A OUTPUT -j DEMOS-VM-EGRESS" >> "${outputState}"
fi
`,
        { mode: 0o755 },
      );
      const envVars = {
        ...process.env,
        DEMOS_IPTABLES: mockIptables,
        DEMOS_IP6TABLES: join(scratch, "missing-ip6tables"),
        DEMOS_IF_INET6: join(scratch, "no-ipv6"),
      };
      const firstApply = spawnSync("bash", [scriptPath, "--vm-apply"], { encoding: "utf8", env: envVars });
      expect(firstApply.status).toBe(0);
      const secondApply = spawnSync("bash", [scriptPath, "--vm-apply"], { encoding: "utf8", env: envVars });
      expect(secondApply.status).toBe(0);
      const outputJumpLines = readFileSync(outputState, "utf8").trim().split("\n");
      expect(outputJumpLines).toEqual(["-A OUTPUT -j DEMOS-VM-EGRESS"]);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("runs the real Python pi-env gateway with auth checks, RemoteExecutionEnv commands, and synchronous /__demos_file I/O", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "srv-demos-pygate-"));
    const botRoot = join(scratch, "bot");
    const outsideFile = join(scratch, "outside-secret.txt");
    mkdirSync(join(botRoot, "outputs"), { recursive: true });
    writeFileSync(outsideFile, "top-secret", "utf8");
    symlinkSync(outsideFile, join(botRoot, "outputs", "escaped-link.txt"));

    const scriptFile = join(scratch, "pi-env-gate.py");
    writeFileSync(scriptFile, PI_ENV_GATEWAY_PY, { mode: 0o700 });
    const secret = "test-gate-secret-123456";
    const expectedTag = createHash("sha256").update(secret).digest("hex").slice(0, 16);

    const probeServer = net.createServer();
    await new Promise<void>((resolve) => probeServer.listen(0, "127.0.0.1", resolve));
    const port = (probeServer.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probeServer.close(() => resolve()));

    const gateProc = spawn("python3", [scriptFile], {
      env: {
        ...process.env,
        PI_ENV_GATE_HOST: "127.0.0.1",
        PI_ENV_GATE_PORT: String(port),
        PI_ENV_GATE_SECRET: secret,
        PI_ENV_DAEMON_BIN: localDaemon(),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    const baseUrl = `http://127.0.0.1:${port}`;
    const syncClient = new SyncGatewayFileClient();
    const endpoint = { baseUrl, vmToken: "unused-loopback-token", gateSecret: secret };
    try {
      await vi.waitFor(
        async () => {
          const res = await fetch(`${baseUrl}/healthz`, { headers: { "X-Pi-Env-Auth": secret } });
          expect(res.status).toBe(200);
          expect(await res.text()).toBe(expectedTag);
        },
        { timeout: 5_000 },
      );

      const denied = await fetch(`${baseUrl}/healthz`, { headers: { "X-Pi-Env-Auth": "wrong-secret" } });
      expect(denied.status).toBe(403);

      const deniedFile = await fetch(
        `${baseUrl}/__demos_file?root=${encodeURIComponent(botRoot)}&path=${encodeURIComponent("outputs/bash-made.bin")}`,
        { headers: { "X-Pi-Env-Auth": "wrong-secret" } },
      );
      expect(deniedFile.status).toBe(403);

      const conn = new Connection({
        transport: async (token, events, signal) => {
          const managed = await openPiEnvWebSocketTransport({
            baseUrl,
            vmToken: "unused-loopback-token",
            gateSecret: secret,
            token,
            events,
            signal,
          });
          return managed.transport;
        },
      });
      try {
        const remoteEnv = new RemoteExecutionEnv({ connection: conn, id: "pi-env:pygate-test", cwd: botRoot });
        expect((await remoteEnv.writeFile("hello.txt", "from-pygate", BACKGROUND_CONTEXT)).ok).toBe(true);
        let out = "";
        const ran = await remoteEnv.exec(
          "cat hello.txt && printf '!' && printf 'png-from-pygate-bash' > outputs/bash-made.bin",
          {
            onOutput: (text) => {
              out += text;
            },
          },
          BACKGROUND_CONTEXT,
        );
        expect(ran).toMatchObject({ ok: true, value: { exitCode: 0 } });
        expect(out).toBe("from-pygate!");

        const syncedBytes = syncClient.readFile(endpoint, botRoot, join(botRoot, "outputs", "bash-made.bin"), "outputs/bash-made.bin");
        expect(Buffer.from(syncedBytes).toString("utf8")).toBe("png-from-pygate-bash");

        syncClient.writeFile(
          endpoint,
          botRoot,
          join(botRoot, "inputs", "pushed.txt"),
          "inputs/pushed.txt",
          Buffer.from("pushed-via-pygate"),
        );
        expect(await remoteEnv.readTextFile("inputs/pushed.txt", BACKGROUND_CONTEXT)).toEqual({ ok: true, value: "pushed-via-pygate" });

        expect(() => syncClient.readFile(endpoint, botRoot, join(botRoot, "outputs", "missing.bin"), "outputs/missing.bin")).toThrow(
          /not found/i,
        );
        expect(() =>
          syncClient.readFile(endpoint, botRoot, join(botRoot, "outputs", "escaped-link.txt"), "outputs/escaped-link.txt"),
        ).toThrow(/Outside this Bot's workspace/);
      } finally {
        await conn.close();
      }
    } finally {
      await syncClient.close();
      gateProc.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        gateProc.once("close", () => resolve());
        setTimeout(() => {
          gateProc.kill("SIGKILL");
          resolve();
        }, 1_000).unref();
      });
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("terminates remote child and grandchild OS processes within 3 seconds on abort and falls back to WS disconnect when CANCEL is dropped", async () => {
    expect(REMOTE_EXEC_ABORT_FALLBACK_MS).toBe(2_000);

    const isPidAlive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code !== "ESRCH";
      }
    };

    const waitPidGone = async (pid: number, timeoutMs: number): Promise<void> => {
      await vi.waitFor(
        () => {
          expect(isPidAlive(pid)).toBe(false);
        },
        { timeout: timeoutMs, interval: 25 },
      );
    };

    const scratch = mkdtempSync(join(tmpdir(), "srv-demos-stop-pygate-"));
    const botRoot = join(scratch, "bot");
    mkdirSync(join(botRoot, "outputs"), { recursive: true });
    const scriptFile = join(scratch, "pi-env-gate.py");
    writeFileSync(scriptFile, PI_ENV_GATEWAY_PY, { mode: 0o700 });
    const secret = "stop-gate-secret-987654";

    const probe = net.createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const gatePort = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    const gateProc = spawn("python3", [scriptFile], {
      env: {
        ...process.env,
        PI_ENV_GATE_HOST: "127.0.0.1",
        PI_ENV_GATE_PORT: String(gatePort),
        PI_ENV_GATE_SECRET: secret,
        PI_ENV_DAEMON_BIN: localDaemon(),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    const gateBaseUrl = `http://127.0.0.1:${gatePort}`;
    let swallowCancel = false;
    let swallowedCancels = 0;
    const proxySockets = new Set<{ destroy(): void }>();

    const encodeWsFrame = (opcode: number, payload: Buffer, masked: boolean): Buffer => {
      const len = payload.byteLength;
      const mask = masked ? Buffer.from([0x12, 0x34, 0x56, 0x78]) : Buffer.alloc(0);
      let headLen = 2;
      if (len >= 65536) headLen += 8;
      else if (len >= 126) headLen += 2;
      const out = Buffer.allocUnsafe(headLen + (masked ? 4 : 0) + len);
      out[0] = 0x80 | opcode;
      const mBit = masked ? 0x80 : 0;
      if (len < 126) out[1] = mBit | len;
      else if (len < 65536) {
        out[1] = mBit | 126;
        out.writeUInt16BE(len, 2);
      } else {
        out[1] = mBit | 127;
        out.writeBigUInt64BE(BigInt(len), 2);
      }
      if (masked) {
        mask.copy(out, headLen);
        for (let i = 0; i < len; i++) out[headLen + 4 + i] = (payload[i] ?? 0) ^ (mask[i & 3] ?? 0);
      } else {
        payload.copy(out, headLen);
      }
      return out;
    };

    const proxyServer = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    proxyServer.on("upgrade", (req, clientSock, head) => {
      proxySockets.add(clientSock);
      if ("setNoDelay" in clientSock && typeof clientSock.setNoDelay === "function") clientSock.setNoDelay(true);
      const upstreamReq = http.request({
        hostname: "127.0.0.1",
        port: gatePort,
        path: req.url || "/__demos_pi_env",
        method: "GET",
        headers: req.headers,
      });
      upstreamReq.on("upgrade", (upRes, upSock, upHead) => {
        proxySockets.add(upSock);
        upSock.setNoDelay(true);
        const accept = String(upRes.headers["sec-websocket-accept"] ?? "");
        clientSock.write(
          `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
        );
        if (upHead.byteLength > 0) clientSock.write(upHead);
        upSock.on("data", (chunk) => {
          if (!clientSock.destroyed) clientSock.write(chunk);
        });
        upSock.on("close", () => {
          proxySockets.delete(upSock);
          clientSock.destroy();
        });
        upSock.on("error", () => clientSock.destroy());

        let buf = head.byteLength > 0 ? Buffer.from(head) : Buffer.alloc(0);
        const pumpClient = () => {
          while (buf.byteLength >= 2) {
            const b1 = buf[0] ?? 0;
            const b2 = buf[1] ?? 0;
            const opcode = b1 & 0x0f;
            const masked = (b2 & 0x80) !== 0;
            let len = b2 & 0x7f;
            let pos = 2;
            if (len === 126) {
              if (buf.byteLength < 4) return;
              len = buf.readUInt16BE(2);
              pos = 4;
            } else if (len === 127) {
              if (buf.byteLength < 10) return;
              len = Number(buf.readBigUInt64BE(2));
              pos = 10;
            }
            const maskLen = masked ? 4 : 0;
            if (buf.byteLength < pos + maskLen + len) return;
            const rawFrame = buf.subarray(0, pos + maskLen + len);
            const payload = Buffer.from(buf.subarray(pos + maskLen, pos + maskLen + len));
            if (masked) {
              for (let i = 0; i < len; i++) payload[i] = (payload[i] ?? 0) ^ (buf[pos + (i & 3)] ?? 0);
            }
            buf = buf.subarray(pos + maskLen + len);

            if (swallowCancel && opcode === 0x2 && payload.byteLength >= 13 && payload.readUInt8(4) === 5) {
              swallowedCancels += 1;
              continue;
            }
            if (!upSock.destroyed) {
              upSock.write(opcode === 0x2 ? encodeWsFrame(0x2, payload, true) : rawFrame);
            }
          }
        };
        clientSock.on("data", (chunk) => {
          buf = buf.byteLength === 0 ? chunk : Buffer.concat([buf, chunk]);
          pumpClient();
        });
        clientSock.on("close", () => {
          proxySockets.delete(clientSock);
          upSock.destroy();
        });
        clientSock.on("error", () => upSock.destroy());
        if (buf.byteLength > 0) pumpClient();
      });
      upstreamReq.on("error", () => clientSock.destroy());
      upstreamReq.end();
    });

    await new Promise<void>((resolve) => proxyServer.listen(0, "127.0.0.1", resolve));
    const proxyPort = (proxyServer.address() as AddressInfo).port;
    const proxyBaseUrl = `http://127.0.0.1:${proxyPort}`;

    const dataDir = makeDataDir();
    const db = new DatabaseSync(join(dataDir, "vault.sqlite"));
    const vault = new AgentSecretVault(db, dataDir);
    const activeTransports = new Set<ManagedGatewayTransport>();
    const fallbackReasons: string[] = [];

    const conn = new Connection({
      transport: async (token, events, signal) => {
        const managed = await openPiEnvWebSocketTransport({
          baseUrl: proxyBaseUrl,
          vmToken: "unused-loopback-token",
          gateSecret: secret,
          token,
          events,
          signal,
          onEnded: () => {
            activeTransports.delete(managed);
          },
        });
        activeTransports.add(managed);
        return managed.transport;
      },
    });

    const vmPool = new DemosVmPool({
      dataDir,
      vault,
      remoteConnectionFactory: () => ({
        connection: conn,
        cwd: botRoot,
        onAbortFallback: (reason) => {
          fallbackReasons.push(reason);
          for (const managed of [...activeTransports]) managed.drop(reason);
          activeTransports.clear();
        },
        hasUnansweredCancel: (sinceMs) => [...activeTransports].some((m) => m.hasUnansweredCancel(sinceMs)),
      }),
    });

    const spawnedPids: number[] = [];
    try {
      await vi.waitFor(
        async () => {
          const res = await fetch(`${gateBaseUrl}/healthz`, { headers: { "X-Pi-Env-Auth": secret } });
          expect(res.status).toBe(200);
        },
        { timeout: 5_000 },
      );

      const env = vmPool.resolveEnv({ ownerId: "alice", botId: "demos" });

      const normalStop = new AbortController();
      let normalReady = false;
      const normalExec = env.exec(
        "sh -c 'sleep 60 & echo $! > outputs/grand1.pid; echo $$ > outputs/child1.pid; echo READY1; wait'",
        {
          onOutput: (text) => {
            if (text.includes("READY1")) normalReady = true;
          },
        },
        withAbortSignal(normalStop.signal, BACKGROUND_CONTEXT),
      );
      await vi.waitFor(() => expect(normalReady).toBe(true), { timeout: 5_000 });
      const child1 = Number(readFileSync(join(botRoot, "outputs", "child1.pid"), "utf8").trim());
      const grand1 = Number(readFileSync(join(botRoot, "outputs", "grand1.pid"), "utf8").trim());
      spawnedPids.push(child1, grand1);
      expect(isPidAlive(child1)).toBe(true);
      expect(isPidAlive(grand1)).toBe(true);

      const normalT0 = Date.now();
      normalStop.abort();
      const normalRes = await normalExec;
      expect(normalRes).toMatchObject({ ok: false, error: { code: "aborted" } });
      await Promise.all([waitPidGone(child1, 3_000), waitPidGone(grand1, 3_000)]);
      expect(Date.now() - normalT0).toBeLessThan(3_000);
      expect(fallbackReasons).toEqual([]);

      swallowCancel = true;
      const fallbackStop = new AbortController();
      let fallbackReady = false;
      const fallbackExec = env.exec(
        "sh -c 'sleep 60 & echo $! > outputs/grand2.pid; echo $$ > outputs/child2.pid; echo READY2; while true; do echo tick; sleep 0.15; done'",
        {
          onOutput: (text) => {
            if (text.includes("READY2")) fallbackReady = true;
          },
        },
        withAbortSignal(fallbackStop.signal, BACKGROUND_CONTEXT),
      );
      await vi.waitFor(() => expect(fallbackReady).toBe(true), { timeout: 5_000 });
      const child2 = Number(readFileSync(join(botRoot, "outputs", "child2.pid"), "utf8").trim());
      const grand2 = Number(readFileSync(join(botRoot, "outputs", "grand2.pid"), "utf8").trim());
      spawnedPids.push(child2, grand2);
      expect(isPidAlive(child2)).toBe(true);
      expect(isPidAlive(grand2)).toBe(true);

      const fallbackT0 = Date.now();
      fallbackStop.abort();
      const fallbackRes = await fallbackExec;
      expect(fallbackRes).toMatchObject({ ok: false, error: { code: "aborted" } });
      await Promise.all([waitPidGone(child2, 3_000), waitPidGone(grand2, 3_000)]);
      expect(Date.now() - fallbackT0).toBeLessThan(3_000);
      expect(swallowedCancels).toBeGreaterThanOrEqual(1);
      expect(fallbackReasons).toEqual(["remote exec cancel unanswered"]);

      swallowCancel = false;
      let recoveredOut = "";
      const recovered = await env.exec(
        "printf 'recovered-ok'",
        {
          onOutput: (text) => {
            recoveredOut += text;
          },
        },
        BACKGROUND_CONTEXT,
      );
      expect(recovered).toMatchObject({ ok: true, value: { exitCode: 0 } });
      expect(recoveredOut).toBe("recovered-ok");
      expect(cloud.uploads).toEqual([]);
      expect(cloud.downloads).toEqual([]);
    } finally {
      for (const pid of spawnedPids) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
      await conn.close();
      await vmPool.close();
      db.close();
      for (const sock of proxySockets) sock.destroy();
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
      gateProc.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        gateProc.once("close", () => resolve());
        setTimeout(() => {
          gateProc.kill("SIGKILL");
          resolve();
        }, 1_000).unref();
      });
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
