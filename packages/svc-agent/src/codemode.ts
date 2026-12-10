import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { asObject } from "@pol/svc-kit";
import { PUBLIC_SCOPE } from "./taint.ts";
import { type AgentTool, checkToolDestinationFlow, type ToolRunContext } from "./tools.ts";

export const MAX_SCRATCHPAD_KEY_BYTES = 256 * 1024;
export const MAX_SCRATCHPAD_JOB_BYTES = 1024 * 1024;
export const MAX_SCRATCHPAD_JOBS = 256;
export const DEFAULT_CODEMODE_TIMEOUT_MS = 10_000;
export const MAX_CODEMODE_TIMEOUT_MS = 30_000;
export const DEFAULT_CODEMODE_MAX_OUTPUT_BYTES = 64_000;
const MAX_IPC_BUFFER_BYTES = 4 * 1024 * 1024;

interface JobPad {
  readonly entries: Map<string, string>;
  totalBytes: number;
}

export class CodemodeScratchpad {
  private readonly jobs = new Map<string, JobPad>();
  private readonly maxJobs: number;

  constructor(maxJobs = MAX_SCRATCHPAD_JOBS) {
    this.maxJobs = Math.max(1, Math.trunc(maxJobs));
  }

  snapshot(jobId: string): Record<string, string> {
    const pad = this.jobs.get(jobId);
    if (!pad) return {};
    this.touch(jobId, pad);
    const out: Record<string, string> = {};
    for (const [k, v] of pad.entries) out[k] = v;
    return out;
  }

  put(jobId: string, key: string, rawJson: string | null): void {
    if (!key || key.length > 256) {
      throw new Error("scratchpad key must be between 1 and 256 characters");
    }
    let pad = this.jobs.get(jobId);
    if (rawJson === null) {
      if (!pad) return;
      const prev = pad.entries.get(key);
      if (prev !== undefined) {
        pad.totalBytes -= Buffer.byteLength(prev, "utf8");
        pad.entries.delete(key);
      }
      this.touch(jobId, pad);
      return;
    }
    const nextBytes = Buffer.byteLength(rawJson, "utf8");
    if (nextBytes > MAX_SCRATCHPAD_KEY_BYTES) {
      throw new Error(`scratchpad value for "${key}" exceeds ${MAX_SCRATCHPAD_KEY_BYTES} bytes`);
    }
    if (!pad) {
      while (this.jobs.size >= this.maxJobs) {
        const oldest = this.jobs.keys().next().value;
        if (oldest === undefined) break;
        this.jobs.delete(oldest);
      }
      pad = { entries: new Map(), totalBytes: 0 };
      this.jobs.set(jobId, pad);
    }
    const prev = pad.entries.get(key);
    const prevBytes = prev === undefined ? 0 : Buffer.byteLength(prev, "utf8");
    const projected = pad.totalBytes - prevBytes + nextBytes;
    if (projected > MAX_SCRATCHPAD_JOB_BYTES) {
      throw new Error(`scratchpad for job exceeds ${MAX_SCRATCHPAD_JOB_BYTES} bytes`);
    }
    pad.entries.set(key, rawJson);
    pad.totalBytes = projected;
    this.touch(jobId, pad);
  }

  get(jobId: string, key: string): unknown {
    const pad = this.jobs.get(jobId);
    if (!pad) return undefined;
    this.touch(jobId, pad);
    const raw = pad.entries.get(key);
    if (raw === undefined) return undefined;
    return JSON.parse(raw);
  }

  deleteJob(jobId: string): void {
    this.jobs.delete(jobId);
  }

  private touch(jobId: string, pad: JobPad): void {
    this.jobs.delete(jobId);
    this.jobs.set(jobId, pad);
  }
}

export interface CodemodeRunOptions {
  readonly code: string;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly ctx: ToolRunContext;
  readonly scratchpad: CodemodeScratchpad;
  readonly resolveTool: (name: string) => AgentTool | undefined;
  readonly isToolAllowed: (tool: AgentTool) => boolean;
}

export interface CodemodeRunResult {
  readonly ok: boolean;
  readonly output: string;
  readonly value: unknown;
  readonly error?: string;
  readonly timedOut?: boolean;
}

function clampText(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const sliced = Buffer.from(text, "utf8").subarray(0, maxBytes).toString("utf8");
  return `${sliced}\n[truncated]`;
}

function toJsonValue(value: unknown): unknown {
  if (value === undefined) return null;
  const serialized = JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item === "bigint") return Number(item);
    if (item instanceof Uint8Array) return `bytes(${item.byteLength})`;
    return item;
  });
  return serialized === undefined ? null : JSON.parse(serialized);
}

const CHILD_RUNNER_SOURCE = `
import dgram from "node:dgram";
import dns from "node:dns";
import http from "node:http";
import http2 from "node:http2";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";

for (const key of Object.keys(process.env)) {
  delete process.env[key];
}

const rawStdoutWrite = process.stdout.write.bind(process.stdout);
const realExit = process.exit.bind(process);

const denyAccess = (label) => {
  const err = new Error(label + " access is denied in codemode");
  err.code = "ERR_ACCESS_DENIED";
  throw err;
};

const denyNet = () => denyAccess("Network");
net.Socket.prototype.connect = denyNet;
net.Server.prototype.listen = denyNet;
dgram.Socket.prototype.bind = denyNet;
dgram.Socket.prototype.send = denyNet;
tls.connect = denyNet;
http.request = denyNet;
http.get = denyNet;
https.request = denyNet;
https.get = denyNet;
http2.connect = denyNet;
dns.lookup = denyNet;
dns.resolve = denyNet;
Object.defineProperty(globalThis, "fetch", {
  value: async () => denyNet(),
  configurable: false,
  writable: false,
});
if ("WebSocket" in globalThis) {
  Object.defineProperty(globalThis, "WebSocket", {
    value: function WebSocketDenied() {
      denyNet();
    },
    configurable: false,
    writable: false,
  });
}

const denyProcess = () => denyAccess("Process control");
process.exit = denyProcess;
process.kill = denyProcess;
process.chdir = denyProcess;
if ("dlopen" in process) process.dlopen = denyProcess;

const outputParts = [];
let outputBytes = 0;
let maxOutputBytes = 64000;

const formatItem = (item) => {
  if (typeof item === "string") return item;
  try {
    const encoded = JSON.stringify(item, (_k, v) => {
      if (typeof v === "bigint") return Number(v);
      if (v instanceof Uint8Array) return "bytes(" + v.byteLength + ")";
      return v;
    });
    return encoded === undefined ? String(item) : encoded;
  } catch {
    return String(item);
  }
};

const appendOutput = (line) => {
  if (outputBytes >= maxOutputBytes) return;
  const chunk = String(line);
  const bytes = Buffer.byteLength(chunk, "utf8");
  if (outputBytes + bytes <= maxOutputBytes) {
    outputParts.push(chunk);
    outputBytes += bytes;
  } else {
    const remain = maxOutputBytes - outputBytes;
    outputParts.push(Buffer.from(chunk, "utf8").subarray(0, remain).toString("utf8"));
    outputBytes = maxOutputBytes;
  }
};

process.stdout.write = (chunk) => {
  appendOutput(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
  return true;
};
process.stderr.write = (chunk) => {
  appendOutput(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
  return true;
};

const textFn = (...items) => {
  const rendered = items.map(formatItem).join(" ");
  appendOutput(rendered + "\\n");
  return rendered;
};

const sandboxConsole = Object.freeze({
  log: (...items) => { textFn(...items); },
  info: (...items) => { textFn(...items); },
  warn: (...items) => { textFn(...items); },
  error: (...items) => { textFn(...items); },
  debug: (...items) => { textFn(...items); },
});

let rpcToken = "";
let initialized = false;
let callSeq = 0;
const pendingCalls = new Map();
const padEntries = new Map();
let padTotalBytes = 0;

const sendFrame = (payload, cb) => {
  rawStdoutWrite(JSON.stringify(payload) + "\\n", cb);
};

const safeValue = (val) => {
  if (val === undefined) return null;
  const raw = JSON.stringify(val, (_k, v) => {
    if (typeof v === "bigint") return Number(v);
    if (v instanceof Uint8Array) return "bytes(" + v.byteLength + ")";
    return v;
  });
  return raw === undefined ? null : JSON.parse(raw);
};

const storeFn = (key, value) => {
  if (typeof key !== "string" || key.length === 0 || key.length > 256) {
    throw new Error("scratchpad key must be a string between 1 and 256 characters");
  }
  if (value === undefined) {
    const prev = padEntries.get(key);
    if (prev !== undefined) {
      padTotalBytes -= Buffer.byteLength(prev, "utf8");
      padEntries.delete(key);
    }
    sendFrame({ token: rpcToken, type: "store", key, raw: null });
    return undefined;
  }
  const raw = JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? Number(v) : v));
  if (raw === undefined) {
    throw new Error("scratchpad value must be JSON-serializable");
  }
  const nextBytes = Buffer.byteLength(raw, "utf8");
  if (nextBytes > ${MAX_SCRATCHPAD_KEY_BYTES}) {
    throw new Error("scratchpad value exceeds 256 KiB per-key limit");
  }
  const prev = padEntries.get(key);
  const prevBytes = prev === undefined ? 0 : Buffer.byteLength(prev, "utf8");
  const projected = padTotalBytes - prevBytes + nextBytes;
  if (projected > ${MAX_SCRATCHPAD_JOB_BYTES}) {
    throw new Error("scratchpad exceeds 1 MiB per-job limit");
  }
  padEntries.set(key, raw);
  padTotalBytes = projected;
  sendFrame({ token: rpcToken, type: "store", key, raw });
  return JSON.parse(raw);
};

const loadFn = (key) => {
  if (typeof key !== "string") throw new Error("scratchpad key must be a string");
  const raw = padEntries.get(key);
  return raw === undefined ? undefined : JSON.parse(raw);
};

const toolsProxy = new Proxy(Object.create(null), {
  get(_target, prop) {
    if (typeof prop !== "string" || prop === "then" || prop === "toJSON" || prop === "valueOf") {
      return undefined;
    }
    return (args = {}) =>
      new Promise((resolve, reject) => {
        const id = ++callSeq;
        pendingCalls.set(id, { resolve, reject });
        sendFrame({ token: rpcToken, type: "call", id, tool: prop, args: args ?? {} });
      });
  },
});

const runScript = async (initMsg) => {
  rpcToken = initMsg.token;
  maxOutputBytes = initMsg.maxOutputBytes;
  const initialPad = initMsg.scratchpad || {};
  for (const [k, raw] of Object.entries(initialPad)) {
    if (typeof raw === "string") {
      padEntries.set(k, raw);
      padTotalBytes += Buffer.byteLength(raw, "utf8");
    }
  }
  try {
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const fn = new AsyncFunction("tools", "text", "store", "load", "console", initMsg.code);
    const result = await fn(toolsProxy, textFn, storeFn, loadFn, sandboxConsole);
    sendFrame(
      {
        token: rpcToken,
        type: "done",
        ok: true,
        output: outputParts.join(""),
        value: safeValue(result),
      },
      () => realExit(0),
    );
  } catch (err) {
    const code = err && typeof err === "object" && typeof err.code === "string" ? err.code : "";
    const baseMsg = err instanceof Error ? err.message : String(err);
    const error = code && !baseMsg.includes(code) ? code + ": " + baseMsg : baseMsg;
    sendFrame(
      {
        token: rpcToken,
        type: "done",
        ok: false,
        output: outputParts.join(""),
        value: null,
        error,
      },
      () => realExit(0),
    );
  }
};

let stdinBuf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  stdinBuf += chunk;
  let nl = stdinBuf.indexOf("\\n");
  while (nl !== -1) {
    const line = stdinBuf.slice(0, nl).trim();
    stdinBuf = stdinBuf.slice(nl + 1);
    nl = stdinBuf.indexOf("\\n");
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (!initialized && msg && msg.type === "init") {
      initialized = true;
      void runScript(msg);
      continue;
    }
    if (msg && msg.type === "result" && typeof msg.id === "number") {
      const waiter = pendingCalls.get(msg.id);
      if (waiter) {
        pendingCalls.delete(msg.id);
        if (msg.ok) waiter.resolve(msg.value);
        else waiter.reject(new Error(typeof msg.error === "string" ? msg.error : "tool call failed"));
      }
    }
  }
});
`;

export function runCodemode(opts: CodemodeRunOptions): Promise<CodemodeRunResult> {
  const rawTimeout =
    typeof opts.timeoutMs === "number" && Number.isFinite(opts.timeoutMs) ? Math.trunc(opts.timeoutMs) : DEFAULT_CODEMODE_TIMEOUT_MS;
  const timeoutMs = Math.max(100, Math.min(MAX_CODEMODE_TIMEOUT_MS, rawTimeout));
  const maxOutputBytes =
    typeof opts.maxOutputBytes === "number" && Number.isFinite(opts.maxOutputBytes) && opts.maxOutputBytes > 0
      ? Math.trunc(opts.maxOutputBytes)
      : DEFAULT_CODEMODE_MAX_OUTPUT_BYTES;

  if (opts.ctx.signal.aborted) {
    return Promise.resolve({
      ok: false,
      output: "",
      value: null,
      error: "codemode aborted",
    });
  }

  return new Promise<CodemodeRunResult>((resolve) => {
    const rpcToken = randomUUID();
    const child = spawn(process.execPath, ["--permission", "--max-old-space-size=64", "--input-type=module", "-e", CHILD_RUNNER_SOURCE], {
      env: {},
      stdio: ["pipe", "pipe", "pipe"],
    });

    let settled = false;
    let timedOut = false;
    let stdoutBuf = "";
    let stderrBuf = "";

    const finish = (res: CodemodeRunResult, forceKill = false): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.ctx.signal.removeEventListener("abort", onAbort);
      if (forceKill && child.exitCode === null && !child.killed) {
        child.kill("SIGKILL");
      }
      resolve(res);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      finish(
        {
          ok: false,
          output: clampText(stderrBuf, maxOutputBytes),
          value: null,
          error: `codemode timed out after ${timeoutMs}ms`,
          timedOut: true,
        },
        true,
      );
    }, timeoutMs);
    timer.unref?.();

    const onAbort = (): void => {
      finish(
        {
          ok: false,
          output: clampText(stderrBuf, maxOutputBytes),
          value: null,
          error: "codemode aborted",
        },
        true,
      );
    };
    opts.ctx.signal.addEventListener("abort", onAbort, { once: true });

    const writeToChild = (payload: Record<string, unknown>): void => {
      if (settled || !child.stdin.writable) return;
      child.stdin.write(`${JSON.stringify(payload)}\n`);
    };

    const handleToolCall = async (frame: Record<string, unknown>): Promise<void> => {
      const id = typeof frame.id === "number" ? frame.id : -1;
      const toolName = typeof frame.tool === "string" ? frame.tool : "";
      if (id < 0) return;
      if (toolName === "codemode") {
        writeToChild({ type: "result", id, ok: false, error: "codemode cannot invoke codemode recursively" });
        return;
      }
      const tool = opts.resolveTool(toolName);
      if (!tool || !opts.isToolAllowed(tool)) {
        writeToChild({ type: "result", id, ok: false, error: `tool "${toolName}" is not available for this job` });
        return;
      }
      const rawArgs = frame.args;
      if (rawArgs !== undefined && (rawArgs === null || typeof rawArgs !== "object" || Array.isArray(rawArgs))) {
        writeToChild({ type: "result", id, ok: false, error: `arguments for "${toolName}" must be an object` });
        return;
      }
      const args = asObject(rawArgs) ?? {};
      const requiresApproval = typeof tool.needsApproval === "function" ? tool.needsApproval(args, opts.ctx) : tool.needsApproval === true;
      if (requiresApproval) {
        writeToChild({
          type: "result",
          id,
          ok: false,
          error: `tool "${toolName}" requires user approval; invoke "${toolName}" directly instead of inside codemode`,
        });
        return;
      }
      const scope = opts.ctx.getTaint ? opts.ctx.getTaint() : PUBLIC_SCOPE;
      const flow = checkToolDestinationFlow(tool, args, opts.ctx, scope);
      if (!flow.ok) {
        writeToChild({
          type: "result",
          id,
          ok: false,
          error: flow.reason,
        });
        return;
      }
      try {
        const out = await tool.execute(args, opts.ctx);
        writeToChild({ type: "result", id, ok: true, value: toJsonValue(out) });
      } catch (err) {
        writeToChild({
          type: "result",
          id,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    };

    const processLine = (rawLine: string): void => {
      const trimmed = rawLine.trim();
      if (!trimmed) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return;
      }
      const frame = asObject(parsed);
      if (!frame || frame.token !== rpcToken) return;
      if (frame.type === "store") {
        if (typeof frame.key === "string") {
          try {
            opts.scratchpad.put(opts.ctx.jobId, frame.key, typeof frame.raw === "string" ? frame.raw : null);
          } catch {
            undefined;
          }
        }
        return;
      }
      if (frame.type === "call") {
        void handleToolCall(frame);
        return;
      }
      if (frame.type === "done") {
        const ok = frame.ok === true;
        const output = clampText(typeof frame.output === "string" ? frame.output : "", maxOutputBytes);
        const error = typeof frame.error === "string" ? frame.error : undefined;
        finish(
          {
            ok,
            output,
            value: frame.value ?? null,
            ...(error !== undefined ? { error } : {}),
          },
          true,
        );
      }
    };

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (settled) return;
      stdoutBuf += chunk;
      if (Buffer.byteLength(stdoutBuf, "utf8") > MAX_IPC_BUFFER_BYTES) {
        finish(
          {
            ok: false,
            output: "",
            value: null,
            error: "codemode IPC frame exceeded maximum buffer size",
          },
          true,
        );
        return;
      }
      let nl = stdoutBuf.indexOf("\n");
      while (nl !== -1) {
        const line = stdoutBuf.slice(0, nl);
        stdoutBuf = stdoutBuf.slice(nl + 1);
        processLine(line);
        if (settled) return;
        nl = stdoutBuf.indexOf("\n");
      }
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      if (settled || Buffer.byteLength(stderrBuf, "utf8") >= maxOutputBytes * 2) return;
      stderrBuf += chunk;
    });

    child.on("error", (err) => {
      finish(
        {
          ok: false,
          output: clampText(stderrBuf, maxOutputBytes),
          value: null,
          error: `codemode failed to start: ${err.message}`,
        },
        true,
      );
    });

    child.on("close", (code, signal) => {
      if (settled) return;
      if (stdoutBuf.trim()) {
        processLine(stdoutBuf);
        stdoutBuf = "";
        if (settled) return;
      }
      const detail = stderrBuf.trim();
      const suffix = detail ? `: ${clampText(detail, 512)}` : "";
      finish({
        ok: false,
        output: clampText(stderrBuf, maxOutputBytes),
        value: null,
        error: timedOut ? `codemode timed out after ${timeoutMs}ms` : `codemode worker exited (${signal ?? code ?? "unknown"})${suffix}`,
        ...(timedOut ? { timedOut: true } : {}),
      });
    });

    writeToChild({
      type: "init",
      token: rpcToken,
      code: opts.code,
      maxOutputBytes,
      scratchpad: opts.scratchpad.snapshot(opts.ctx.jobId),
    });
  });
}
