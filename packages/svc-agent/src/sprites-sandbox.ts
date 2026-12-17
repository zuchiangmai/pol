import { createHash } from "node:crypto";
import { asObject } from "@pol/svc-kit";
import type { ExeEgressPolicy, SandboxBackend, SandboxExecRequest, SandboxExecResult } from "./sandbox.ts";

export const SPRITES_API = "https://api.sprites.dev";
const DEFAULT_MAX_OUTPUT_BYTES = 64_000;
const MAX_TIMEOUT_MS = 600_000;
const CONTROL_TIMEOUT_MS = 120_000;
const ENV_KEY = /^[A-Z_][A-Z0-9_]{0,63}$/;

export interface FlySpritesSandboxOptions {
  readonly token: () => string | undefined;
  readonly baseUrl?: string;
  readonly namePrefix?: string;
  readonly egress?: () => ExeEgressPolicy | undefined;
  readonly fetcher?: typeof fetch;
}

class SpritesFailure extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "SpritesFailure";
    this.status = status;
  }
}

function quote(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

export function spritesScript(req: Pick<SandboxExecRequest, "code" | "language" | "cwd">): string {
  const b64 = Buffer.from(req.code, "utf8").toString("base64");
  const ext = req.language === "js" ? "mjs" : req.language === "py" ? "py" : "sh";
  const bin = req.language === "js" ? "node" : req.language === "py" ? "python3" : "sh";
  const cwd = req.cwd ?? "/workspace";
  const script = `/tmp/pol-run-${createHash("sha256").update(req.code).digest("hex").slice(0, 12)}.${ext}`;
  return `mkdir -p /workspace && cd ${quote(cwd)} && printf %s ${quote(b64)} | base64 -d > ${script} && ${bin} ${script}`;
}

export function parseSpritesExec(raw: string): SandboxExecResult {
  let result: SandboxExecResult | undefined;
  const out: string[] = [];
  const err: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let frame: Record<string, unknown> | undefined;
    try {
      frame = asObject(JSON.parse(line));
    } catch {
      continue;
    }
    if (!frame) continue;
    const decode = (value: unknown) =>
      typeof value !== "string" ? "" : frame?.encoding === "base64" ? Buffer.from(value, "base64").toString("utf8") : value;
    if (frame.type === "stdout") out.push(decode(frame.data));
    else if (frame.type === "stderr") err.push(decode(frame.data));
    else if (frame.type === "exec") {
      result = {
        stdout: decode(frame.stdout) || out.join(""),
        stderr: decode(frame.stderr) || err.join(""),
        exitCode: typeof frame.exit_status === "number" ? frame.exit_status : 1,
      };
    } else if (frame.type === "error") {
      const body = asObject(frame.error);
      const code = typeof body?.code === "string" ? body.code : "error";
      const message = typeof body?.message === "string" ? body.message : code;
      return {
        stdout: out.join(""),
        stderr: `${err.join("")}${message}\n`,
        exitCode: 124,
        ...(code === "exec_timeout" ? { timedOut: true } : {}),
      };
    }
  }
  return result ?? { stdout: out.join(""), stderr: err.join("") || "The sandbox ended the command without a result.", exitCode: 1 };
}

export function flySpritesSandbox(opts: FlySpritesSandboxOptions): SandboxBackend {
  const base = (opts.baseUrl ?? SPRITES_API).replace(/\/+$/, "");
  const prefix = opts.namePrefix ?? "pol-";
  const fetcher = opts.fetcher ?? fetch;
  const live = new Map<string, string>();
  const creating = new Map<string, Promise<string>>();

  const nameOf = (sessionId: string) => `${prefix}${createHash("sha256").update(sessionId).digest("hex").slice(0, 20)}`;

  const request = async (method: string, path: string, body: unknown, timeoutMs: number, signal?: AbortSignal) => {
    const token = opts.token();
    if (!token) throw new SpritesFailure(401, "No Sprites token is set.");
    const timeout = AbortSignal.timeout(timeoutMs);
    const res = await fetcher(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const text = await res.text();
    if (!res.ok) throw new SpritesFailure(res.status, `Sprites ${method} ${path} failed with ${res.status}: ${text.slice(0, 200)}`);
    return text;
  };

  const denyAll = (name: string, signal?: AbortSignal) =>
    request("POST", `/v1/sprites/${name}/policy/network`, { rules: [{ domain: "*", action: "deny" }] }, CONTROL_TIMEOUT_MS, signal);

  const ensure = async (sessionId: string, signal?: AbortSignal): Promise<string> => {
    const known = live.get(sessionId);
    if (known) return known;
    const pending = creating.get(sessionId);
    if (pending) return pending;
    const name = nameOf(sessionId);
    const work = (async () => {
      try {
        await request("POST", "/v1/sprites", { name }, CONTROL_TIMEOUT_MS, signal);
      } catch (err) {
        if (!(err instanceof SpritesFailure && err.status === 409)) throw err;
      }
      if ((opts.egress?.() ?? "none") !== "all") await denyAll(name, signal);
      live.set(sessionId, name);
      return name;
    })();
    creating.set(sessionId, work);
    try {
      return await work;
    } finally {
      creating.delete(sessionId);
    }
  };

  const destroy = async (name: string) => {
    try {
      await request("DELETE", `/v1/sprites/${name}`, undefined, CONTROL_TIMEOUT_MS);
    } catch (err) {
      if (!(err instanceof SpritesFailure && err.status === 404)) throw err;
    }
  };

  const run = async (name: string, req: SandboxExecRequest): Promise<SandboxExecResult> => {
    const env = Object.fromEntries(Object.entries(req.env ?? {}).filter(([key]) => ENV_KEY.test(key)));
    const timeoutMs = Math.min(Math.max(1, req.timeoutMs), MAX_TIMEOUT_MS);
    const raw = await request(
      "POST",
      `/v1/sprites/${name}/exec`,
      {
        command: spritesScript(req),
        env,
        timeout_ms: timeoutMs,
        max_output_bytes: req.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES,
        stream: false,
      },
      timeoutMs + CONTROL_TIMEOUT_MS,
      req.signal,
    );
    return { ...parseSpritesExec(raw), sandboxId: name };
  };

  return {
    name: "fly-sprites",
    vmNameOf: (sessionId) => live.get(sessionId),
    hasSession: (sessionId) => live.has(sessionId),
    async exec(req) {
      if (req.sessionId) return run(await ensure(req.sessionId, req.signal), req);
      const once = `once-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const name = await ensure(once, req.signal);
      try {
        return await run(name, req);
      } finally {
        live.delete(once);
        await destroy(name);
      }
    },
    async checkSession(sessionId, timeoutMs, signal) {
      const name = live.get(sessionId);
      if (!name) return false;
      try {
        await request("GET", `/v1/sprites/${name}`, undefined, timeoutMs, signal);
        return true;
      } catch {
        return false;
      }
    },
    async ensureSession(sessionId, _timeoutMs, signal) {
      await ensure(sessionId, signal);
    },
    async restrictEgress(sessionId) {
      const name = live.get(sessionId);
      if (name) await denyAll(name);
    },
    async pauseSession() {},
    async resumeSession() {},
    releaseSession(sessionId) {
      const name = live.get(sessionId);
      live.delete(sessionId);
      if (name) void destroy(name).catch(() => {});
    },
    async closeSession(sessionId) {
      const name = live.get(sessionId);
      live.delete(sessionId);
      if (name) await destroy(name);
    },
    async dispose() {
      const names = [...live.values()];
      live.clear();
      await Promise.allSettled(names.map(destroy));
    },
  };
}
