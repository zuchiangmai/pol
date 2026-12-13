import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import { asArray, asObject } from "@pol/svc-kit";
import { buildPolPiBridgeSource } from "./gate.ts";
import { type ExeDevSandboxOptions, exeDevSandbox, type SandboxBackend } from "./sandbox.ts";

export const GATE_URL = "https://polis.exe.xyz/.well-known/pol-agent-gate";

export interface GateLike {
  handle(req: Request): Promise<Response>;
}

export interface FakePiRun {
  readonly vm: string;
  readonly prompt: string;
  readonly env: Readonly<Record<string, string>>;
  readonly tools: readonly string[];
}

interface ChatMessage {
  readonly role: string;
  readonly content: string;
  readonly tool_calls?: readonly ToolCall[];
  readonly tool_call_id?: string;
}

interface ToolCall {
  readonly id: string;
  readonly type: "function";
  readonly function: { readonly name: string; readonly arguments: string };
}

interface ToolSpec {
  readonly type: "function";
  readonly function: { readonly name: string; readonly description: string; readonly parameters: unknown };
}

export async function createPiToolResultHook(dir: string) {
  const bridge = join(dir, "bridge.mjs");
  writeFileSync(bridge, buildPolPiBridgeSource());
  const plugin = await import(pathToFileURL(bridge).href);
  type Hook = (event: unknown, ctx: { cwd: string }) => Promise<{ content: { text: string }[] } | undefined>;
  const hooks = new Map<string, Hook>();
  plugin.default({ registerTool() {}, on: (key: string, hook: Hook) => hooks.set(key, hook) });
  const handle = hooks.get("tool_result");
  if (!handle) throw new Error("missing tool_result handler");
  return handle;
}

const PI_BUILTIN_TOOLS: readonly ToolSpec[] = [
  {
    type: "function",
    function: {
      name: "read",
      description: "Read a file.",
      parameters: { type: "object", required: ["path"], properties: { path: { type: "string" } } },
    },
  },
  {
    type: "function",
    function: {
      name: "write",
      description: "Write a file.",
      parameters: { type: "object", required: ["path", "content"], properties: { path: { type: "string" }, content: { type: "string" } } },
    },
  },
  {
    type: "function",
    function: {
      name: "edit",
      description: "Replace text in a file.",
      parameters: {
        type: "object",
        required: ["path", "oldText", "newText"],
        properties: { path: { type: "string" }, oldText: { type: "string" }, newText: { type: "string" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "bash",
      description: "Run a shell command.",
      parameters: { type: "object", required: ["command"], properties: { command: { type: "string" } } },
    },
  },
  {
    type: "function",
    function: {
      name: "ls",
      description: "List a directory.",
      parameters: { type: "object", properties: { path: { type: "string" } } },
    },
  },
];

const PI_COMMAND = "exec pi --mode json";

function parseShellQuoted(src: string, start: number): { readonly value: string; readonly end: number } {
  let pos = start;
  let value = "";
  while (src[pos] === "'") {
    const close = src.indexOf("'", pos + 1);
    if (close < 0) throw new Error("unterminated shell quote");
    value += src.slice(pos + 1, close);
    pos = close + 1;
    if (src.startsWith(`"'"`, pos)) {
      value += "'";
      pos += 3;
      continue;
    }
    break;
  }
  return { value, end: pos };
}

function parseRemoteCommand(inner: string): { readonly env: Record<string, string>; readonly code: string } {
  const env: Record<string, string> = {};
  let pos = 0;
  while (inner.startsWith("export ", pos)) {
    const m = /^export ([A-Za-z_][A-Za-z0-9_]*)=/.exec(inner.slice(pos));
    if (!m?.[1]) break;
    const parsed = parseShellQuoted(inner, pos + m[0].length);
    env[m[1]] = parsed.value;
    pos = parsed.end;
    if (inner.startsWith("; ", pos)) pos += 2;
  }
  const script = /printf %s '([A-Za-z0-9+/=]*)' \| base64 -d/.exec(inner.slice(pos));
  return { env, code: script?.[1] ? Buffer.from(script[1], "base64").toString("utf8") : "" };
}

function bridgeSession(workspace: string, env: Readonly<Record<string, string>>, gate: GateLike) {
  const source = readFileSync(join(workspace, ".pol", "pol-bridge.mjs"), "utf8").replace(
    "export default function polBridge(pi)",
    "return function polBridge(pi)",
  );
  const factory = new Function("process", "fetch", source);
  const register = factory({ env }, (url: string, init: RequestInit) => gate.handle(new Request(url, init)));
  const out: ToolSpec[] = [];
  const queue: Record<"steer" | "followUp", string[]> = { steer: [], followUp: [] };
  let turnEnd: ((event: unknown) => Promise<void>) | undefined;
  register({
    registerTool(tool: { name: string; description: string; parameters: unknown }) {
      out.push({ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters } });
    },
    on(name: string, handler: (event: unknown) => Promise<void>) {
      if (name === "turn_end") turnEnd = handler;
    },
    sendUserMessage(text: string, opts: { deliverAs: "steer" | "followUp" }) {
      queue[opts.deliverAs].push(text);
    },
  });
  return {
    tools: out,
    async nextInput(hasCalls: boolean) {
      await turnEnd?.({ message: { stopReason: hasCalls ? "toolUse" : "stop" } });
      return queue.steer.shift() ?? (hasCalls ? undefined : queue.followUp.shift());
    },
  };
}

function parseSse(raw: string): { readonly text: string; readonly calls: ToolCall[]; readonly error?: string } {
  let text = "";
  const calls: ToolCall[] = [];
  let error: string | undefined;
  for (const frame of raw.split("\n\n")) {
    const line = frame.trim();
    if (!line.startsWith("data: ")) continue;
    const payload = line.slice(6);
    if (payload === "[DONE]") break;
    const obj = asObject(JSON.parse(payload));
    const errObj = asObject(obj?.error);
    if (errObj && typeof errObj.message === "string") {
      error = errObj.message;
      continue;
    }
    const delta = asObject(asObject(asArray(obj?.choices)?.[0])?.delta);
    if (typeof delta?.content === "string") text += delta.content;
    for (const raw of asArray(delta?.tool_calls) ?? []) {
      const tc = asObject(raw);
      const fn = asObject(tc?.function);
      if (typeof tc?.id === "string" && typeof fn?.name === "string") {
        calls.push({
          id: tc.id,
          type: "function",
          function: { name: fn.name, arguments: typeof fn.arguments === "string" ? fn.arguments : "{}" },
        });
      }
    }
  }
  return { text, calls, ...(error !== undefined ? { error } : {}) };
}

function workspacePath(workspace: string, raw: unknown): string {
  if (typeof raw !== "string" || raw.trim() === "") throw new Error("path is required");
  const clean = raw.trim();
  const rel = clean.startsWith("/workspace") ? posix.relative("/workspace", clean) : clean;
  const full = join(workspace, rel);
  if (full !== workspace && !full.startsWith(`${workspace}/`)) throw new Error(`path ${clean} escapes /workspace`);
  return full;
}

function runBuiltin(name: string, args: Record<string, unknown>, workspace: string, pathEnv: string): string {
  if (name === "read") return readFileSync(workspacePath(workspace, args.path), "utf8");
  if (name === "write") {
    const full = workspacePath(workspace, args.path);
    const content = typeof args.content === "string" ? args.content : "";
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
    return `Successfully wrote ${Buffer.byteLength(content, "utf8")} bytes to ${String(args.path)}`;
  }
  if (name === "edit") {
    const full = workspacePath(workspace, args.path);
    const before = readFileSync(full, "utf8");
    const oldText = typeof args.oldText === "string" ? args.oldText : "";
    if (!oldText || !before.includes(oldText)) throw new Error(`Could not find the text in ${String(args.path)}`);
    writeFileSync(
      full,
      before.replace(oldText, () => (typeof args.newText === "string" ? args.newText : "")),
      "utf8",
    );
    return `Successfully replaced text in ${String(args.path)}`;
  }
  if (name === "ls") {
    const full = args.path === undefined ? workspace : workspacePath(workspace, args.path);
    return readdirSync(full).sort().join("\n");
  }
  const proc = spawnSync("sh", ["-c", typeof args.command === "string" ? args.command : ""], {
    cwd: workspace,
    env: { PATH: pathEnv, HOME: workspace },
    encoding: "utf8",
    timeout: 15_000,
  });
  const output = `${proc.stdout ?? ""}${proc.stderr ?? ""}`;
  if (proc.status !== 0) throw new Error(`${output}\nCommand exited with code ${proc.status ?? 1}`);
  return output;
}

async function runFakePi(
  gate: GateLike,
  env: Readonly<Record<string, string>>,
  workspace: string,
  pathEnv: string,
  runs: FakePiRun[],
  vm: string,
  code: string,
): Promise<{ readonly stdout: string; readonly exitCode: number }> {
  const gateUrl = (env.POL_GATE_URL ?? GATE_URL).replace(/\/+$/, "");
  const auth = { authorization: `Bearer ${env.POL_GATE_TOKEN ?? ""}`, "content-type": "application/json" };
  const system = env.POL_BRIEF ? "Analyze the supplied brief independently." : readFileSync(join(workspace, ".pol", "SYSTEM.md"), "utf8");
  const sessionFile = join(workspace, ".pi", "session.jsonl");
  const persist = !code.includes("--no-session");
  const history: ChatMessage[] =
    persist && existsSync(sessionFile)
      ? readFileSync(sessionFile, "utf8")
          .split("\n")
          .filter((l) => l.trim() !== "")
          .map((l) => JSON.parse(l) as ChatMessage)
      : [];
  const prompt = env.POL_BRIEF ? "Brief: " + env.POL_BRIEF : (env.POL_PROMPT ?? "");
  const fresh: ChatMessage[] = [{ role: "user", content: prompt }];
  const bridge = bridgeSession(workspace, env, gate);
  const bridgeNames = new Set(bridge.tools.map((t) => t.function.name));
  const tools = code.includes("--no-tools") ? [] : [...PI_BUILTIN_TOOLS, ...bridge.tools];
  runs.push({ vm, prompt, env, tools: tools.map((t) => t.function.name) });
  const lines: string[] = [];
  const emit = (ev: Record<string, unknown>): void => {
    lines.push(JSON.stringify(ev));
  };
  let failed: string | undefined;

  for (let step = 0; step < 100; step++) {
    const res = await gate.handle(
      new Request(`${gateUrl}/v1/chat/completions`, {
        method: "POST",
        headers: auth,
        body: JSON.stringify({
          model: "pol-routed",
          stream: true,
          messages: [{ role: "system", content: system }, ...history, ...fresh],
          tools,
        }),
      }),
    );
    const parsed = res.ok
      ? parseSse(await res.text())
      : { text: "", calls: [], error: String(asObject(asObject(await res.json())?.error)?.message ?? `status ${res.status}`) };
    if (parsed.error !== undefined) {
      failed = parsed.error;
      emit({ type: "message_end", message: { role: "assistant", content: [], stopReason: "error", errorMessage: parsed.error } });
      break;
    }
    fresh.push({ role: "assistant", content: parsed.text, ...(parsed.calls.length > 0 ? { tool_calls: parsed.calls } : {}) });
    emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: parsed.text }] } });
    for (const call of parsed.calls) {
      const rawName = call.function.name;
      const bridged = bridgeNames.has(rawName) ? rawName : bridgeNames.has(`pol_${rawName}`) ? `pol_${rawName}` : undefined;
      const toolName = bridged ?? rawName;
      let args: Record<string, unknown> = {};
      try {
        args = asObject(JSON.parse(call.function.arguments || "{}")) ?? {};
      } catch {
        args = {};
      }
      emit({ type: "tool_execution_start", toolCallId: call.id, toolName, args });
      let text: string;
      let isError = false;
      try {
        if (bridged) {
          const rpc = await gate.handle(
            new Request(`${gateUrl}/rpc`, {
              method: "POST",
              headers: auth,
              body: JSON.stringify({ tool: bridged, args, callId: call.id }),
            }),
          );
          const data = asObject(await rpc.json()) ?? {};
          if (!rpc.ok || data.ok === false) {
            throw new Error(typeof data.error === "string" ? data.error : `gate rpc ${bridged} failed with status ${rpc.status}`);
          }
          const out = data.parked ? data : data.result;
          text = typeof out === "string" ? out : JSON.stringify(out);
        } else if (PI_BUILTIN_TOOLS.some((t) => t.function.name === rawName)) {
          text = runBuiltin(rawName, args, workspace, pathEnv);
        } else {
          throw new Error(`Tool ${rawName} not found`);
        }
      } catch (err) {
        text = err instanceof Error ? err.message : String(err);
        isError = true;
      }
      emit({ type: "tool_execution_end", toolCallId: call.id, toolName, result: { content: [{ type: "text", text }] }, isError });
      fresh.push({ role: "tool", tool_call_id: call.id, content: text });
    }
    const next = await bridge.nextInput(parsed.calls.length > 0);
    if (next) fresh.push({ role: "user", content: next });
    else if (parsed.calls.length === 0) break;
  }

  if (persist) {
    mkdirSync(dirname(sessionFile), { recursive: true });
    writeFileSync(sessionFile, [...history, ...fresh].map((m) => JSON.stringify(m)).join("\n"), "utf8");
  }
  return { stdout: `${lines.join("\n")}\n`, exitCode: failed === undefined ? 0 : 1 };
}

export interface FakePiVmOptions {
  readonly piInstalled?: boolean;
  readonly piBinDir?: string;
}

export function createPiVm(baseDir: string, opts: FakePiVmOptions = {}) {
  const vmDirs = new Map<string, { readonly workspace: string; readonly tmp: string; readonly pool: string }>();
  const createdVms: string[] = [];
  const createdAt = new Map<string, string>();
  const removedVms: string[] = [];
  const pausedVms: string[] = [];
  const resumedVms: string[] = [];
  const rawCommands: string[] = [];
  const piRuns: FakePiRun[] = [];
  let gate: GateLike | undefined;
  const pathEnv = [...(opts.piBinDir ? [opts.piBinDir] : []), dirname(process.execPath), process.env.PATH ?? "/usr/bin:/bin"].join(":");

  const unquote = (raw: string): string => {
    const t = raw.trim();
    return t.startsWith("'") && t.endsWith("'") ? t.slice(1, -1).replace(/'"'"'/g, "'") : t;
  };

  const allocateVm = (vmName: string, command: string): void => {
    const pool = / --pool=([^ ]+)/.exec(command)?.[1];
    if (!pool) throw new Error("Missing shared pool.");
    const workspace = join(baseDir, vmName, "workspace");
    const tmp = join(baseDir, vmName, "tmp");
    mkdirSync(workspace, { recursive: true });
    mkdirSync(tmp, { recursive: true });
    vmDirs.set(vmName, { workspace, tmp, pool });
    createdVms.push(vmName);
    createdAt.set(vmName, new Date().toISOString());
  };

  const ok = (text: string): Response => new Response(text, { status: 200, headers: { "x-exe-exit": "0" } });
  const ndjson = (stdout: string, stderr: string, exitCode: number): Response =>
    new Response(
      [
        ...(stdout ? [JSON.stringify({ stdout: Buffer.from(stdout, "utf8").toString("base64") })] : []),
        ...(stderr ? [JSON.stringify({ stderr: Buffer.from(stderr, "utf8").toString("base64") })] : []),
        JSON.stringify({ exit_code: exitCode }),
      ].join("\n"),
      { status: 200, headers: { "content-type": "application/x-ndjson" } },
    );

  const fetcher: typeof fetch = (input, init) => {
    const signal = init?.signal;
    if (!signal) return handle(input, init);
    if (signal.aborted) return Promise.reject(signal.reason);
    return new Promise<Response>((resolve, reject) => {
      const onAbort = (): void => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      handle(input, init)
        .then(resolve, reject)
        .finally(() => signal.removeEventListener("abort", onAbort));
    });
  };

  const handle = async (_input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const body = typeof init?.body === "string" ? init.body : "";
    rawCommands.push(body);
    if (body === "ls --json") {
      const vms = Array.from(vmDirs.keys(), (vm_name) => ({
        vm_name,
        created_at: createdAt.get(vm_name),
        type: "pool",
        pool_name: vmDirs.get(vm_name)?.pool,
        tags: ["pol-sbx"],
        status:
          pausedVms.filter((name) => name === vm_name).length > resumedVms.filter((name) => name === vm_name).length ? "paused" : "running",
      }));
      return ndjson(JSON.stringify({ vms }), "", 0);
    }
    if (body.startsWith("cp ")) {
      const m = /^cp\s+([a-z0-9-]+)\s+([a-z0-9-]+)/i.exec(body);
      if (!m?.[2]) return new Response("bad cp", { status: 400, headers: { "x-exe-exit": "1" } });
      allocateVm(m[2], body);
      return ok("cloned\n");
    }
    if (body.startsWith("new ")) {
      const m = /--name\s+([a-z0-9-]+)/i.exec(body);
      if (!m?.[1]) return new Response("bad new", { status: 400, headers: { "x-exe-exit": "1" } });
      allocateVm(m[1], body);
      return ok("created\n");
    }
    if (body.startsWith("tag ") || body.startsWith("egress ")) return ok("ok\n");
    if (body.startsWith("pause ")) {
      pausedVms.push(body.slice(6).trim());
      return ok("paused\n");
    }
    if (body.startsWith("resume ")) {
      resumedVms.push(body.slice(7).trim());
      return ok("resumed\n");
    }
    if (body.startsWith("rm ")) {
      const vmName = body.slice(3).trim();
      vmDirs.delete(vmName);
      rmSync(join(baseDir, vmName), { recursive: true, force: true });
      removedVms.push(vmName);
      return ok("removed\n");
    }
    if (body.startsWith("ssh ")) {
      const m = /^ssh\s+([a-z0-9-]+)\s+([\s\S]+)$/i.exec(body);
      const vm = m?.[1];
      const dirs = vm ? vmDirs.get(vm) : undefined;
      if (!vm || !dirs || !m?.[2]) return new Response("unknown vm", { status: 404, headers: { "x-exe-exit": "1" } });
      const raw = unquote(m[2]);
      const remote = parseRemoteCommand(raw);
      if (
        (remote.code.includes(PI_COMMAND) || (remote.env.POL_BRIEF && remote.code.includes("exec pi --provider pol-gate"))) &&
        opts.piBinDir === undefined
      ) {
        if (opts.piInstalled === false) return ndjson("", "", 127);
        if (!gate) throw new Error("fake pi has no gate attached");
        const res = await runFakePi(gate, remote.env, dirs.workspace, pathEnv, piRuns, vm, remote.code);
        return ndjson(res.stdout, "", res.exitCode);
      }
      const inner = raw
        .replace(/\/workspace(?![A-Za-z0-9_-])/g, dirs.workspace)
        .replace(/\/tmp\/pol-ckpt\.tar\.zst/g, `${dirs.tmp}/pol-ckpt.tar.zst`)
        .replace(/\/tmp\/run(-[a-z0-9]+)?\.(mjs|py|sh)/g, (_s, id: string | undefined, ext: string) => `${dirs.tmp}/run${id ?? ""}.${ext}`);
      const proc = spawnSync("sh", ["-lc", inner], {
        cwd: dirs.workspace,
        env: { PATH: pathEnv, HOME: dirs.tmp },
        encoding: "utf8",
        timeout: 15_000,
      });
      return ndjson(proc.stdout ?? "", proc.stderr ?? "", proc.status ?? 1);
    }
    return new Response("unsupported", { status: 400, headers: { "x-exe-exit": "1" } });
  };

  return {
    fetcher,
    vmDirs,
    createdVms,
    removedVms,
    pausedVms,
    resumedVms,
    rawCommands,
    piRuns,
    getPublicGateUrl: (): string => GATE_URL,
    attach(next: GateLike): void {
      gate = next;
    },
    sandbox(extra: Partial<ExeDevSandboxOptions> = {}): SandboxBackend {
      return exeDevSandbox({
        baseUrl: "https://exe.dev",
        token: "exe1_fake_pi",
        image: "exeuntu",
        baseVm: "pol-agent-base",
        egress: "all",
        ...extra,
        fetcher,
      });
    },
  };
}

export type PiVm = ReturnType<typeof createPiVm>;
