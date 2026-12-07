import { randomUUID } from "node:crypto";
import { type Live, readLive } from "@pol/boot/config";

export type SandboxLanguage = "sh" | "js" | "py";

export type ExeEgressPolicy = "integrations" | "none" | "all";

export interface SandboxExecRequest {
  readonly code: string;
  readonly language: SandboxLanguage;
  readonly timeoutMs: number;
  readonly maxOutputBytes?: number;
  readonly signal?: AbortSignal;
  readonly env?: Readonly<Record<string, string>>;
}

export interface SandboxExecResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly timedOut?: boolean;
  readonly sandboxId?: string;
}

export interface SandboxBackend {
  readonly name: string;
  exec(req: SandboxExecRequest): Promise<SandboxExecResult>;
}

export interface IronProxyConfig {
  readonly proxyUrl?: string;
  readonly caFile?: string;
  readonly noProxy?: string;
  readonly proxyTokens?: Readonly<Record<string, string>>;
  readonly allowHosts?: readonly string[];
}

export interface ExeDevSandboxOptions {
  readonly baseUrl: string;
  readonly token: Live<string | undefined> | (() => string | undefined);
  readonly image: string;
  readonly egress: Live<ExeEgressPolicy>;
  readonly standalone?: Live<boolean> | (() => boolean);
  readonly integrations?: Live<readonly string[]> | (() => readonly string[]);
  readonly ironProxy?: Live<IronProxyConfig | undefined> | (() => IronProxyConfig | undefined);
  readonly fetcher?: typeof fetch;
  readonly namePrefix?: string;
}

const ENV_KEY = /^[A-Z_][A-Z0-9_]{0,63}$/;
const INTEGRATION_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const DEFAULT_MAX_OUTPUT = 64_000;
const CLEANUP_TIMEOUT_MS = 10_000;

export function isBlockedHost(raw: string): boolean {
  const host = raw
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  if (host === "::1" || host === "0:0:0:0:0:0:0:1" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd"))
    return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!ipv4) return false;
  const a = Number(ipv4[1]);
  const b = Number(ipv4[2]);
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

export function parseProxyTokens(raw: string | undefined): Record<string, string> {
  if (!raw || raw.trim() === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("iron-proxy tokens must be a valid JSON object");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("iron-proxy tokens must be a JSON object");
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (!ENV_KEY.test(k)) throw new Error(`invalid iron-proxy token env key: ${k}`);
    if (typeof v !== "string" || v.length === 0) throw new Error(`iron-proxy token for ${k} must be a non-empty string`);
    out[k] = v;
  }
  return out;
}

export function buildIronProxyEnv(config: IronProxyConfig | undefined): Record<string, string> {
  if (!config) return {};
  const env: Record<string, string> = {};
  if (config.allowHosts) {
    for (const host of config.allowHosts) {
      if (isBlockedHost(host)) throw new Error(`blocked iron-proxy allowlist host: ${host}`);
    }
  }
  if (config.proxyUrl) {
    const parsed = new URL(config.proxyUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`iron-proxy URL must use http or https, got ${parsed.protocol}`);
    }
    env.HTTP_PROXY = config.proxyUrl;
    env.HTTPS_PROXY = config.proxyUrl;
    env.ALL_PROXY = config.proxyUrl;
    env.NO_PROXY = config.noProxy ?? "169.254.169.254,localhost,127.0.0.1";
  }
  if (config.caFile) {
    env.NODE_EXTRA_CA_CERTS = config.caFile;
    env.SSL_CERT_FILE = config.caFile;
  }
  if (config.proxyTokens) {
    for (const [k, v] of Object.entries(config.proxyTokens)) {
      if (!ENV_KEY.test(k)) throw new Error(`invalid iron-proxy token env key: ${k}`);
      env[k] = v;
    }
  }
  return env;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

function clampOutput(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n[truncated ${text.length - limit} chars]`;
}

function buildRemoteCommand(req: SandboxExecRequest, env: Readonly<Record<string, string>>): string {
  const b64 = Buffer.from(req.code, "utf8").toString("base64");
  const exports = Object.entries(env)
    .filter(([k]) => ENV_KEY.test(k))
    .map(([k, v]) => `export ${k}=${shellQuote(v)}`)
    .join("; ");
  const prefix = exports ? `${exports}; ` : "";
  const runner =
    req.language === "js"
      ? `printf %s ${shellQuote(b64)} | base64 -d > /tmp/run.mjs && node /tmp/run.mjs`
      : req.language === "py"
        ? `printf %s ${shellQuote(b64)} | base64 -d > /tmp/run.py && python3 /tmp/run.py`
        : `printf %s ${shellQuote(b64)} | base64 -d > /tmp/run.sh && sh /tmp/run.sh`;
  return `${prefix}${runner}`;
}

function parseExitCode(res: Response): number {
  const header = res.headers.get("x-exe-exit");
  if (header !== null) {
    const parsed = Number.parseInt(header.trim(), 10);
    if (Number.isFinite(parsed)) return parsed;
  }
  return res.ok ? 0 : 1;
}

function parseNdjsonBody(
  raw: string,
  fallbackExit: number,
): { readonly stdout: string; readonly stderr: string; readonly exitCode: number } {
  const outChunks: Buffer[] = [];
  const errChunks: Buffer[] = [];
  let exitCode = fallbackExit;
  let sawFrame = false;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let frame: unknown;
    try {
      frame = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!frame || typeof frame !== "object" || Array.isArray(frame)) continue;
    const obj = frame as Record<string, unknown>;
    if (typeof obj.stdout === "string") {
      outChunks.push(Buffer.from(obj.stdout, "base64"));
      sawFrame = true;
    }
    if (typeof obj.stderr === "string") {
      errChunks.push(Buffer.from(obj.stderr, "base64"));
      sawFrame = true;
    }
    if (typeof obj.exit_code === "number" && Number.isFinite(obj.exit_code)) {
      exitCode = obj.exit_code;
      sawFrame = true;
    }
    if (typeof obj.error === "string" && obj.error.length > 0) {
      errChunks.push(Buffer.from(`${obj.error}\n`, "utf8"));
      if (exitCode === 0) exitCode = 1;
      sawFrame = true;
    }
  }
  if (!sawFrame) {
    return { stdout: raw, stderr: "", exitCode: fallbackExit };
  }
  return {
    stdout: Buffer.concat(outChunks).toString("utf8"),
    stderr: Buffer.concat(errChunks).toString("utf8"),
    exitCode,
  };
}

function combineSignals(
  timeoutMs: number,
  outer?: AbortSignal,
): { readonly signal: AbortSignal; readonly cleanup: () => void; readonly didTimeout: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`sandbox timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  const onOuter = (): void => {
    controller.abort(outer?.reason ?? new Error("aborted"));
  };
  if (outer) {
    if (outer.aborted) onOuter();
    else outer.addEventListener("abort", onOuter, { once: true });
  }
  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      outer?.removeEventListener("abort", onOuter);
    },
  };
}

export function exeDevSandbox(opts: ExeDevSandboxOptions): SandboxBackend {
  const fetcher = opts.fetcher ?? fetch;
  const base = opts.baseUrl.replace(/\/+$/, "");
  const prefix = (opts.namePrefix ?? "pol-sbx").replace(/[^a-z0-9-]/gi, "-").toLowerCase();

  const postExec = async (
    command: string,
    token: string,
    signal: AbortSignal,
  ): Promise<{ readonly status: number; readonly exitCode: number; readonly stdout: string; readonly stderr: string }> => {
    const res = await fetcher(`${base}/exec`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/x-ndjson",
        "content-type": "text/plain; charset=utf-8",
      },
      body: command,
      signal,
    });
    const text = await res.text();
    const fallbackExit = parseExitCode(res);
    const contentType = res.headers.get("content-type")?.toLowerCase() ?? "";
    if (contentType.includes("x-ndjson")) {
      const parsed = parseNdjsonBody(text, fallbackExit);
      return { status: res.status, exitCode: parsed.exitCode, stdout: parsed.stdout, stderr: parsed.stderr };
    }
    return { status: res.status, exitCode: fallbackExit, stdout: text, stderr: "" };
  };

  return {
    name: "exe.dev",
    async exec(req) {
      const token = typeof opts.token === "function" ? opts.token() : readLive(opts.token);
      if (!token) throw new Error("exe.dev sandbox token is not configured");
      const egress = readLive(opts.egress);
      if (egress !== "integrations" && egress !== "none" && egress !== "all") {
        throw new Error(`unsupported exe.dev egress policy: ${String(egress)}`);
      }
      const standalone =
        opts.standalone === undefined ? true : typeof opts.standalone === "function" ? opts.standalone() : readLive(opts.standalone);
      const rawIntegrations =
        opts.integrations === undefined ? [] : typeof opts.integrations === "function" ? opts.integrations() : readLive(opts.integrations);
      const integrations = egress === "none" ? [] : rawIntegrations.map((s) => s.trim()).filter((s) => INTEGRATION_NAME.test(s));
      const proxyCfg =
        opts.ironProxy === undefined ? undefined : typeof opts.ironProxy === "function" ? opts.ironProxy() : readLive(opts.ironProxy);
      const proxyEnv = buildIronProxyEnv(proxyCfg);
      const mergedEnv: Record<string, string> = { ...proxyEnv };
      if (req.env) {
        for (const [k, v] of Object.entries(req.env)) {
          if (ENV_KEY.test(k) && !(k in mergedEnv)) mergedEnv[k] = v;
        }
      }
      const vmName = `${prefix}-${randomUUID().replace(/-/g, "").slice(0, 12)}`;
      const maxBytes = req.maxOutputBytes ?? DEFAULT_MAX_OUTPUT;
      const runSignal = combineSignals(req.timeoutMs, req.signal);
      let created = false;
      try {
        const exeEgress = egress === "all" ? "all" : "integrations";
        const flags = [
          "new",
          ...(standalone ? ["--sandbox"] : []),
          "--no-email",
          "--name",
          vmName,
          "--image",
          shellQuote(opts.image),
          `--egress=${exeEgress}`,
          ...integrations.map((item) => `--integration=${item}`),
        ];
        const createCmd = flags.join(" ");
        const createRes = await postExec(createCmd, token, runSignal.signal);
        if (createRes.status >= 400 || createRes.exitCode !== 0) {
          const detail = (createRes.stderr || createRes.stdout).trim();
          throw new Error(`exe.dev create failed (${createRes.status}/${createRes.exitCode}): ${detail}`);
        }
        created = true;
        const inner = buildRemoteCommand(req, mergedEnv);
        const execCmd = `ssh ${vmName} -- sh -lc ${shellQuote(inner)}`;
        const execRes = await postExec(execCmd, token, runSignal.signal);
        return {
          stdout: clampOutput(execRes.stdout, maxBytes),
          stderr: clampOutput(execRes.stderr, maxBytes),
          exitCode: execRes.exitCode,
          sandboxId: vmName,
        };
      } catch (err) {
        if (runSignal.didTimeout()) {
          return {
            stdout: "",
            stderr: `sandbox timed out after ${req.timeoutMs}ms`,
            exitCode: 124,
            timedOut: true,
            sandboxId: vmName,
          };
        }
        throw err;
      } finally {
        runSignal.cleanup();
        if (created) {
          const rmSignal = combineSignals(CLEANUP_TIMEOUT_MS);
          try {
            await postExec(`rm ${vmName}`, token, rmSignal.signal);
          } catch {
            undefined;
          } finally {
            rmSignal.cleanup();
          }
        }
      }
    },
  };
}
