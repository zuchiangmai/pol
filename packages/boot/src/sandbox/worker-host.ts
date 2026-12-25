import { Cid, type Header, type RecordInput, type ValueMap } from "@pol/zu";
import { type Component, Context, Fiber, Service } from "cordis";
import { grantedSlots } from "../grant.ts";
import { SandboxError } from "./facade.ts";
import { buildOpaqueSandboxHtml, GUEST_RUNTIME } from "./worker-guest.ts";

export { buildOpaqueSandboxHtml };

/** Options for spawning an isolated third-party Worker / opaque-origin sandbox. */
export interface WorkerSandboxOptions {
  readonly publisher?: string;
  readonly timeoutMs?: number;
  readonly spawnTimeoutMs?: number;
  readonly print?: (line: string) => void;
  readonly inject?: readonly string[];
  readonly chunks?: Readonly<Record<string, string>>;
  readonly validateInject?: (inject: unknown) => void;
  readonly onTypes?: (types: unknown) => void;
}

/** Static command descriptor extracted from an isolated Worker plugin. */
export interface WorkerCommandDescriptor {
  readonly doc: string;
  readonly effect: "read" | "write";
  readonly args: Record<string, unknown>;
  readonly ret?: Record<string, unknown>;
  readonly errs?: Readonly<Record<string, string>>;
  readonly confirm?: boolean;
}

/** Raw manifest metadata extracted from an untrusted bundle inside an isolated Worker without running `apply(ctx)`. */
export interface InspectedBundle {
  readonly inject: unknown;
  readonly grants: Record<string, unknown>;
  readonly grantsValid: boolean;
  readonly types: unknown[];
  readonly typesValid: boolean;
  readonly commands?: Record<string, WorkerCommandDescriptor>;
}

/** Two-stage prepared third-party Worker plugin with explicit Cordis `inject` and early teardown hook. */
export interface PreparedWorkerPlugin {
  readonly plugin: Component.Object;
  readonly inject: unknown;
  readonly types: unknown[];
  readonly commands: () => Readonly<Record<string, WorkerCommandDescriptor>>;
  invokeCommand(command: string, args?: unknown): Promise<unknown>;
  dispose(): Promise<void>;
}

interface HostSource {
  getSnapshot(): unknown;
  subscribe(listener: () => void): () => void;
}

interface HostData {
  read(type: string): Promise<{ key: string; value: ValueMap }[]>;
  write(type: string, key: string, value: ValueMap): Promise<void>;
  remove(type: string, key: string): Promise<void>;
}

interface HostKeys {
  sign(input: RecordInput, body?: ValueMap): Promise<Header>;
}

interface HostStore {
  query(q: Record<string, unknown>): Promise<unknown[]>;
  localQuery?(q: Record<string, unknown>): Promise<unknown[]>;
  write(input: Record<string, unknown>): Promise<Header>;
  remove(input: Record<string, unknown>): Promise<Header>;
  verify(header: Header): Promise<boolean>;
}

interface HostCity {
  now(): unknown;
  refresh(options?: unknown): Promise<unknown>;
  settled(): Promise<unknown>;
  readonly source?: HostSource;
}

interface HostClock {
  now(): number;
  zone(at?: number): number;
  readonly day?: HostSource;
}

interface HostFiles {
  put(bytes: Uint8Array, type: string): Promise<unknown>;
  read(cid: string): Promise<Uint8Array | undefined>;
  state(cid: string): Promise<unknown>;
  watch(fn: (cid: string) => void): () => void;
}

interface HostGarden {
  find(name: string): Promise<string | undefined>;
  of(did: string): Promise<unknown>;
  mine(): Promise<unknown>;
}

interface HostServiceBridge {
  call(call: string, input: ValueMap): Promise<ValueMap>;
}

interface HostViews {
  register(slot: string, component: (props: Record<string, unknown>) => unknown): () => void;
  fill(slot: string, content: unknown): () => void;
  refresh(): void;
}

interface ReactiveCell extends HostSource {
  set(next: unknown): void;
}

interface Transport {
  send(msg: Record<string, unknown>): void;
  onMessage(fn: (msg: Record<string, unknown>) => void): void;
  onClose(fn: (err: SandboxError) => void): void;
  terminate(): Promise<void>;
}

interface NodeChildProcess {
  readonly pid?: number;
  readonly connected: boolean;
  readonly exitCode: number | null;
  readonly signalCode: string | null;
  readonly killed: boolean;
  send(message: unknown, callback?: (error: Error | null) => void): boolean;
  kill(signal?: string): boolean;
  on(event: "message", listener: (message: unknown) => void): this;
  on(event: "error", listener: (err: Error) => void): this;
  on(event: "exit", listener: (code: number | null, signal: string | null) => void): this;
  on(event: "close", listener: (code: number | null, signal: string | null) => void): this;
}

interface NodeChildProcessModule {
  spawn(
    command: string,
    args: readonly string[],
    options: {
      readonly env: Record<string, string>;
      readonly stdio: readonly ("ignore" | "ipc")[];
      readonly serialization: "advanced";
    },
  ): NodeChildProcess;
}

const CB_KEYS = new Set(["onClick", "onInput", "onToggle", "onFile"]);

function makeCell(initial: unknown): ReactiveCell {
  let value = initial;
  const subs = new Set<() => void>();
  return {
    getSnapshot: () => value,
    subscribe: (fn) => {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
    set(next) {
      if (Object.is(value, next)) return;
      value = next;
      for (const fn of [...subs]) fn();
    },
  };
}

function isHostSource(v: unknown): v is HostSource {
  return (
    v !== null &&
    typeof v === "object" &&
    typeof (v as Partial<HostSource>).getSnapshot === "function" &&
    typeof (v as Partial<HostSource>).subscribe === "function"
  );
}

function checkNoCapability(value: unknown, label: string): void {
  if (value instanceof Context) throw new SandboxError(`${label} may not receive a Context`);
  if (value instanceof Fiber) throw new SandboxError(`${label} may not receive a Fiber`);
  if (value instanceof Service) throw new SandboxError(`${label} may not receive a Service`);
  if (typeof value === "function" && value.prototype instanceof Service) {
    throw new SandboxError(`${label} may not receive a Service`);
  }
  if (typeof CryptoKey !== "undefined" && value instanceof CryptoKey) {
    throw new SandboxError(`${label} may not receive a CryptoKey`);
  }
}

function validateCommandArgs(value: unknown, label: string, active = new Set<object>()): void {
  checkNoCapability(value, label);
  if (
    value === null ||
    value === undefined ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "string"
  ) {
    return;
  }
  if (typeof value !== "object") {
    throw new SandboxError(`${label} arguments must be plain DRISL values`);
  }
  if (active.has(value)) {
    throw new SandboxError(`${label} arguments must not contain circular references`);
  }
  if (Cid.isCid(value)) {
    let keys: (string | symbol)[];
    try {
      keys = Reflect.ownKeys(value);
    } catch {
      throw new SandboxError(`${label} arguments exposed a revoked or trapping Proxy`);
    }
    active.add(value);
    for (const key of keys) {
      if (key === "toString" || key === "toJSON" || key === Symbol.for("pol.zu.cid")) continue;
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (!desc || desc.get !== undefined || desc.set !== undefined) {
        throw new SandboxError(`${label} arguments must not contain accessor properties`);
      }
      if (key === "bytes" && desc.value instanceof Uint8Array) continue;
      validateCommandArgs(desc.value, label, active);
    }
    active.delete(value);
    return;
  }
  const INLINE_BYTES_KEY_CHECK_MAX = 65_536;

  if (value instanceof Uint8Array) {
    if (Object.getPrototypeOf(value) !== Uint8Array.prototype) {
      throw new SandboxError(`${label} arguments must use plain Uint8Array bytes`);
    }
    const len = value.length;
    for (const sym of Object.getOwnPropertySymbols(value)) {
      const desc = Object.getOwnPropertyDescriptor(value, sym);
      if (desc?.value !== undefined) checkNoCapability(desc.value, label);
      throw new SandboxError(`${label} arguments must not contain symbol properties`);
    }
    if (len <= INLINE_BYTES_KEY_CHECK_MAX) {
      for (const key of Object.getOwnPropertyNames(value)) {
        const idx = Number(key);
        if (Number.isInteger(idx) && idx >= 0 && idx < len && String(idx) === key) continue;
        const desc = Object.getOwnPropertyDescriptor(value, key);
        if (!desc || desc.get !== undefined || desc.set !== undefined) {
          throw new SandboxError(`${label} arguments must not contain accessor properties`);
        }
        validateCommandArgs(desc.value, label, active);
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype) {
      throw new SandboxError(`${label} arguments must use plain Array lists`);
    }
    let keys: (string | symbol)[];
    try {
      keys = Reflect.ownKeys(value);
    } catch {
      throw new SandboxError(`${label} arguments exposed a revoked or trapping Proxy`);
    }
    active.add(value);
    for (const key of keys) {
      if (key === "length") continue;
      if (typeof key !== "string") {
        const symDesc = Object.getOwnPropertyDescriptor(value, key);
        if (symDesc?.value !== undefined) checkNoCapability(symDesc.value, label);
        throw new SandboxError(`${label} arguments must not contain symbol properties`);
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (!desc || desc.get !== undefined || desc.set !== undefined) {
        throw new SandboxError(`${label} arguments must not contain accessor properties`);
      }
      validateCommandArgs(desc.value, label, active);
    }
    active.delete(value);
    return;
  }
  let proto: unknown;
  let keys: (string | symbol)[];
  try {
    proto = Object.getPrototypeOf(value);
    keys = Reflect.ownKeys(value);
  } catch {
    throw new SandboxError(`${label} arguments exposed a revoked or trapping Proxy`);
  }
  if (proto !== Object.prototype && proto !== null) {
    throw new SandboxError(`${label} arguments must be plain DRISL objects`);
  }
  active.add(value);
  for (const key of keys) {
    if (typeof key !== "string") {
      const symDesc = Object.getOwnPropertyDescriptor(value, key);
      if (symDesc?.value !== undefined) checkNoCapability(symDesc.value, label);
      throw new SandboxError(`${label} arguments must not contain symbol properties`);
    }
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || desc.get !== undefined || desc.set !== undefined) {
      throw new SandboxError(`${label} arguments must not contain accessor properties`);
    }
    validateCommandArgs(desc.value, label, active);
    if (!desc.enumerable) {
      throw new SandboxError(`${label} arguments must not contain non-enumerable properties`);
    }
  }
  active.delete(value);
}

function encodeWire(v: unknown): unknown {
  if (v === null || v === undefined || typeof v !== "object") return v;
  if (Cid.isCid(v)) return { $cid: v.bytes };
  if (v instanceof Uint8Array) return v.byteLength > 65_536 ? v.slice() : v;
  if (v instanceof Map) return new Map([...v.entries()].map(([k, val]) => [encodeWire(k), encodeWire(val)]));
  if (v instanceof Set) return new Set([...v.values()].map((val) => encodeWire(val)));
  if (Array.isArray(v)) return v.map((item) => encodeWire(item));
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v)) out[k] = encodeWire(val);
  return out;
}

function decodeWire(v: unknown): unknown {
  if (v === null || v === undefined || typeof v !== "object") return v;
  if (v instanceof Uint8Array) return v;
  if (v instanceof Map) return new Map([...v.entries()].map(([k, val]) => [decodeWire(k), decodeWire(val)]));
  if (v instanceof Set) return new Set([...v.values()].map((val) => decodeWire(val)));
  if (Array.isArray(v)) return v.map((item) => decodeWire(item));
  const rec = v as Record<string, unknown>;
  if (rec.$cid instanceof Uint8Array && Object.keys(rec).length === 1) return Cid.fromBytes(rec.$cid);
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(rec)) out[k] = decodeWire(val);
  return out;
}

function reviveView(
  node: unknown,
  slot: string,
  invoke: (slot: string, cb: number, args: readonly unknown[]) => Promise<unknown>,
): unknown {
  if (node === null || node === undefined || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map((c) => reviveView(c, slot, invoke));
  const el = node as { tag?: unknown; props?: Record<string, unknown>; children?: unknown[] };
  if (typeof el.tag !== "string") return node;
  const props: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(el.props ?? {})) {
    if (CB_KEYS.has(k) && val !== null && typeof val === "object" && typeof (val as { $cb?: unknown }).$cb === "number") {
      const cbId = (val as { $cb: number }).$cb;
      props[k] = (...args: unknown[]) => invoke(slot, cbId, args);
    } else props[k] = val;
  }
  return { tag: el.tag, props, children: Array.isArray(el.children) ? el.children.map((c) => reviveView(c, slot, invoke)) : [] };
}

const NODE_NET_STUB_URL = "pol-sandbox:denied-net";

const NODE_NET_STUB_SOURCE = [
  'const deny = () => { const e = new Error("Network access is denied"); e.code = "ERR_ACCESS_DENIED"; throw e; };',
  "export class Socket { connect() { deny(); } bind() { deny(); } send() { deny(); } }",
  "export class Server { listen() { deny(); } }",
  "export class TLSSocket extends Socket {}",
  "export class Resolver { resolve() { deny(); } lookup() { deny(); } }",
  "export const connect = deny, createConnection = deny, createServer = deny, createSecureServer = deny, createSocket = deny, request = deny, get = deny, lookup = deny, resolve = deny, resolve4 = deny, resolve6 = deny;",
  "export default { Socket, Server, TLSSocket, Resolver, connect, createConnection, createServer, createSecureServer, createSocket, request, get, lookup, resolve, resolve4, resolve6, promises: { lookup: deny, resolve: deny, Resolver } };",
].join("\n");

const NODE_BOOTSTRAP_SOURCE = [
  'import * as nodeModule from "node:module";',
  "for (const key of Object.keys(process.env)) { delete process.env[key]; }",
  "const rawSend = process._send.bind(process);",
  "const ipcSend = (msg) => rawSend(msg, undefined, { swallowErrors: false });",
  "const ipcOn = process.on.bind(process);",
  "delete process.report;",
  "delete process.send;",
  "delete process._send;",
  "delete process.disconnect;",
  'Reflect.deleteProperty(process, "_channel");',
  "delete process.getBuiltinModule;",
  'const denyProc = () => { const e = new Error("Process control is denied"); e.code = "ERR_ACCESS_DENIED"; throw e; };',
  "process.kill = denyProc;",
  "process.chdir = denyProc;",
  'if ("dlopen" in process) process.dlopen = denyProc;',
  'process.cwd = () => "/";',
  "process.argv = [];",
  "process.execArgv = [];",
  'try { Object.defineProperty(process, "execPath", { value: "", configurable: false, writable: false }); } catch {}',
  'try { Object.defineProperty(process, "argv0", { value: "", configurable: false, writable: false }); } catch {}',
  'try { Object.defineProperty(process, "ppid", { value: 0, configurable: false, writable: false }); } catch {}',
  'if (typeof nodeModule.registerHooks === "function") {',
  '  const denied = new Set(["process", "sqlite", "os", "v8", "vm", "module", "cluster", "repl", "sea", "test", "trace_events", "inspector", "inspector/promises", "diagnostics_channel", "perf_hooks", "async_hooks", "readline", "readline/promises", "tty", "domain"]);',
  '  const netMods = new Set(["net", "tls", "http", "https", "http2", "dgram", "dns", "dns/promises"]);',
  `  const stubUrl = ${JSON.stringify(NODE_NET_STUB_URL)};`,
  `  const stubSrc = ${JSON.stringify(NODE_NET_STUB_SOURCE)};`,
  "  nodeModule.registerHooks({",
  "    resolve(specifier, context, nextResolve) {",
  "      const specText = String(specifier);",
  "      const lower = specText.toLowerCase();",
  '      const bare = lower.startsWith("node:") ? specText.slice(5) : specText;',
  "      const bareLower = bare.toLowerCase();",
  '      if (netMods.has(bareLower) || bareLower.startsWith("_http_") || bareLower.startsWith("_tls_")) return { url: stubUrl, shortCircuit: true };',
  '      if (denied.has(bareLower) || bareLower === "test" || bareLower.startsWith("test/") || lower.startsWith(".") || lower.startsWith("/") || lower.startsWith("file:") || lower.startsWith("data:")) {',
  '        const err = new Error("Access to module " + specText + " is denied");',
  '        err.code = "ERR_ACCESS_DENIED";',
  "        throw err;",
  "      }",
  "      return nextResolve(specifier, context);",
  "    },",
  "    load(url, context, nextLoad) {",
  '      if (url === stubUrl) return { format: "module", source: stubSrc, shortCircuit: true };',
  "      return nextLoad(url, context);",
  "    },",
  "  });",
  "}",
  'Reflect.deleteProperty(globalThis, "process");',
  `(${GUEST_RUNTIME})((msg) => { ipcSend(msg); }, (fn) => { ipcOn("message", (m) => { if (m !== null && typeof m === "object") fn(m); }); });`,
].join("\n");

async function spawnTransport(): Promise<Transport> {
  if (typeof process === "object" && process !== null && typeof process.versions?.node === "string") {
    const spec = `node:${"child_process"}`;
    const { spawn } = (await import(/* @vite-ignore */ spec)) as NodeChildProcessModule;
    const child = spawn(process.execPath, ["--permission", "--max-old-space-size=64", "--input-type=module", "-e", NODE_BOOTSTRAP_SOURCE], {
      env: {},
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      serialization: "advanced",
    });
    let closed = false;
    let reaped = false;
    let closeErr: SandboxError | undefined;
    let recv: ((msg: Record<string, unknown>) => void) | undefined;
    let closeHandler: ((err: SandboxError) => void) | undefined;
    const exitWaiters = new Set<() => void>();

    const markReaped = (): void => {
      reaped = true;
      for (const resolve of exitWaiters) resolve();
      exitWaiters.clear();
    };

    const notifyClose = (err: SandboxError): void => {
      if (closed) return;
      closed = true;
      closeErr = err;
      recv = undefined;
      const fn = closeHandler;
      closeHandler = undefined;
      fn?.(err);
    };

    child.on("message", (raw) => {
      if (!closed && raw !== null && typeof raw === "object") {
        recv?.(raw as Record<string, unknown>);
      }
    });

    child.on("error", (err) => {
      if (child.pid === undefined) markReaped();
      notifyClose(new SandboxError(`sandbox process error: ${err.message}`));
    });

    child.on("exit", (code, signal) => {
      notifyClose(new SandboxError(`sandbox process exited unexpectedly (${signal ?? code ?? "unknown"})`));
    });

    child.on("close", (code, signal) => {
      markReaped();
      notifyClose(new SandboxError(`sandbox process closed unexpectedly (${signal ?? code ?? "unknown"})`));
    });

    return {
      send(msg) {
        if (closed || !child.connected) return;
        try {
          child.send(msg, (err) => {
            if (err && !closed) {
              notifyClose(new SandboxError(`sandbox IPC send failed: ${err.message}`));
            }
          });
        } catch (err) {
          if (!closed) {
            const detail = err instanceof Error ? err.message : String(err);
            notifyClose(new SandboxError(`sandbox IPC send failed: ${detail}`));
          }
        }
      },
      onMessage(fn) {
        recv = closed ? undefined : fn;
      },
      onClose(fn) {
        if (closed) {
          fn(closeErr ?? new SandboxError("sandbox process already closed"));
          return;
        }
        closeHandler = fn;
      },
      async terminate() {
        closed = true;
        recv = undefined;
        closeHandler = undefined;
        if (reaped) return;
        await new Promise<void>((resolve) => {
          exitWaiters.add(resolve);
          if (child.exitCode === null && child.signalCode === null && !child.killed) {
            try {
              child.kill("SIGKILL");
            } catch {
              markReaped();
            }
          }
        });
      },
    };
  }
  const { port1, port2 } = new MessageChannel();
  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.style.display = "none";
  iframe.srcdoc = buildOpaqueSandboxHtml();
  await new Promise<void>((resolve) => {
    iframe.addEventListener("load", () => resolve(), { once: true });
    (document.head ?? document.documentElement).append(iframe);
  });
  iframe.contentWindow?.postMessage({ kind: "port", port: port2 }, "*", [port2]);
  return {
    send(msg) {
      port1.postMessage(msg);
    },
    onMessage(fn) {
      port1.onmessage = (ev: MessageEvent<Record<string, unknown>>) => fn(ev.data);
    },
    onClose() {},
    async terminate() {
      port1.onmessage = null;
      port1.close();
      iframe.contentWindow?.postMessage({ kind: "kill" }, "*");
      iframe.remove();
    },
  };
}

function splitInject(
  inject: unknown,
  extra: readonly string[],
): { readonly required: string[]; readonly optional: string[]; readonly all: string[] } {
  if (Array.isArray(inject)) {
    const req = inject.filter((x): x is string => typeof x === "string");
    return { required: req, optional: [], all: [...new Set([...req, ...extra])] };
  }
  if (inject !== null && typeof inject === "object") {
    if ("required" in inject || "optional" in inject) {
      const req = Array.isArray((inject as { required?: unknown }).required)
        ? (inject as { required: unknown[] }).required.filter((x): x is string => typeof x === "string")
        : [];
      const opt = Array.isArray((inject as { optional?: unknown }).optional)
        ? (inject as { optional: unknown[] }).optional.filter((x): x is string => typeof x === "string")
        : [];
      return { required: req, optional: opt, all: [...new Set([...req, ...opt, ...extra])] };
    }
    const keys = Object.keys(inject);
    return { required: keys, optional: [], all: [...new Set([...keys, ...extra])] };
  }
  return { required: [], optional: [], all: [...extra] };
}

function reconstructError(name: unknown, message: unknown): Error {
  const text = typeof message === "string" ? message : String(message);
  if (name === "SandboxError") return new SandboxError(text);
  const err = new Error(text);
  if (typeof name === "string" && name !== "") err.name = name;
  return err;
}

function serializeDomain(
  val: unknown,
): { kind: "single"; value: unknown } | { kind: "record"; values: Record<string, unknown> } | undefined {
  if (isHostSource(val)) {
    return { kind: "single", value: encodeWire(val.getSnapshot()) };
  }
  if (val !== null && typeof val === "object" && !Array.isArray(val)) {
    const values: Record<string, unknown> = {};
    let count = 0;
    for (const [k, member] of Object.entries(val)) {
      if (isHostSource(member)) {
        values[k] = encodeWire(member.getSnapshot());
        count += 1;
      }
    }
    if (count > 0) return { kind: "record", values };
  }
  return undefined;
}

function parseWorkerCommands(raw: unknown): Record<string, WorkerCommandDescriptor> | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, WorkerCommandDescriptor> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === null || typeof v !== "object" || Array.isArray(v)) continue;
    const item = v as Record<string, unknown>;
    if (
      typeof item.doc !== "string" ||
      (item.effect !== "read" && item.effect !== "write") ||
      item.args === null ||
      typeof item.args !== "object" ||
      Array.isArray(item.args)
    ) {
      continue;
    }
    out[k] = {
      doc: item.doc,
      effect: item.effect,
      args: item.args as Record<string, unknown>,
      ...(item.ret && typeof item.ret === "object" && !Array.isArray(item.ret) ? { ret: item.ret as Record<string, unknown> } : {}),
      ...(item.errs && typeof item.errs === "object" && !Array.isArray(item.errs) ? { errs: item.errs as Record<string, string> } : {}),
      ...(item.confirm === true ? { confirm: true } : {}),
    };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Evaluates a bundle inside a short-lived isolated Worker to extract its manifest without main-thread execution. */
export async function inspectBundleInWorker(
  source: string,
  options: { readonly timeoutMs?: number; readonly spawnTimeoutMs?: number; readonly chunks?: Readonly<Record<string, string>> } = {},
): Promise<InspectedBundle> {
  const transport = await spawnTransport();
  const timeoutMs = options.timeoutMs ?? 2_000;
  const spawnMs = options.spawnTimeoutMs ?? Math.max(timeoutMs, 2_000);
  try {
    return await new Promise<InspectedBundle>((resolve, reject) => {
      let watchdog = setTimeout(() => {
        reject(new SandboxError(`manifest failed to spawn within ${spawnMs}ms`));
      }, spawnMs);
      transport.onClose((err) => {
        clearTimeout(watchdog);
        reject(err);
      });
      transport.onMessage((msg) => {
        if (msg.kind === "booted") {
          clearTimeout(watchdog);
          watchdog = setTimeout(() => {
            reject(new SandboxError(`manifest timed out after ${timeoutMs}ms`));
          }, timeoutMs);
          transport.send({ kind: "eval", name: "manifest", source, ...(options.chunks ? { chunks: options.chunks } : {}) });
        } else if (msg.kind === "hello") {
          clearTimeout(watchdog);
          const commands = parseWorkerCommands(msg.commands);
          resolve({
            inject: msg.inject,
            grants: (msg.grants && typeof msg.grants === "object" && !Array.isArray(msg.grants) ? msg.grants : {}) as Record<
              string,
              unknown
            >,
            grantsValid: msg.grantsValid !== false,
            types: Array.isArray(msg.types) ? msg.types : [],
            typesValid: msg.typesValid !== false,
            ...(commands ? { commands } : {}),
          });
        } else if (msg.kind === "error") {
          clearTimeout(watchdog);
          reject(reconstructError(msg.name, msg.message));
        }
      });
    });
  } finally {
    await transport.terminate();
  }
}

/** Host-side MessagePort bridge and preemptive lifecycle supervisor for an untrusted third-party Worker plugin. */
export class WorkerSandbox {
  readonly name: string;
  private ctx: Context | undefined;
  private readonly transport: Transport;
  private readonly timeoutMs: number;
  private readonly publisher: string;
  private readonly print: (line: string) => void;
  private readonly slots = new Map<string, ReactiveCell>();
  private readonly slotNav = new Map<string, { path: string; go?: (path: string) => void }>();
  private readonly cleanups: (() => void)[] = [];
  private readonly pendingCbs = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private readonly pendingCmds = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private readonly registeredCommands = new Map<string, WorkerCommandDescriptor>();
  private readonly pendingAcks = new Map<number, ReturnType<typeof setTimeout>>();
  private pendingPhase: ((err: Error) => void) | undefined;
  private termReason: SandboxError | undefined;
  private helloInfo: InspectedBundle | undefined;
  private seq = 1;
  private dead = false;
  private killing: Promise<void> | undefined;

  private constructor(name: string, transport: Transport, options: WorkerSandboxOptions) {
    this.name = name;
    this.transport = transport;
    this.timeoutMs = options.timeoutMs ?? 2_000;
    this.publisher = options.publisher ?? "third-party";
    this.print = options.print ?? (() => undefined);
    this.transport.onClose((err) => {
      void this.terminate(err);
    });
  }

  get terminated(): boolean {
    return this.dead;
  }

  /** Stage 1: spawns the Worker and evaluates the bundle factory to read `inject` and `types` before Cordis injection. */
  static async evaluate(name: string, source: string, options: WorkerSandboxOptions = {}): Promise<WorkerSandbox> {
    const transport = await spawnTransport();
    const box = new WorkerSandbox(name, transport, options);
    const spawnMs = options.spawnTimeoutMs ?? Math.max(box.timeoutMs, 2_000);
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let watchdog = setTimeout(() => {
        const err = new SandboxError(`${name} failed to spawn within ${spawnMs}ms`);
        settle(() => void box.terminate(err).then(() => reject(err)));
      }, spawnMs);
      const settle = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        box.pendingPhase = undefined;
        clearTimeout(watchdog);
        fn();
      };
      box.pendingPhase = (err) => {
        settle(() => reject(err));
      };
      transport.onMessage((msg) => {
        if (msg.kind === "booted") {
          clearTimeout(watchdog);
          watchdog = setTimeout(() => {
            const err = new SandboxError(`${name} timed out after ${box.timeoutMs}ms`);
            settle(() => void box.terminate(err).then(() => reject(err)));
          }, box.timeoutMs);
          transport.send({ kind: "eval", name, source, ...(options.chunks ? { chunks: options.chunks } : {}) });
        } else if (msg.kind === "log" && typeof msg.line === "string") {
          box.print(msg.line);
        } else if (msg.kind === "hello") {
          try {
            options.validateInject?.(msg.inject);
            options.onTypes?.(msg.types);
            const commands = parseWorkerCommands(msg.commands);
            if (commands) {
              for (const [ck, cdesc] of Object.entries(commands)) box.registeredCommands.set(ck, cdesc);
            }
            box.helloInfo = {
              inject: msg.inject,
              grants: (msg.grants && typeof msg.grants === "object" && !Array.isArray(msg.grants) ? msg.grants : {}) as Record<
                string,
                unknown
              >,
              grantsValid: msg.grantsValid !== false,
              types: Array.isArray(msg.types) ? msg.types : [],
              typesValid: msg.typesValid !== false,
              ...(commands ? { commands } : {}),
            };
            settle(resolve);
          } catch (err) {
            const failure = err instanceof Error ? err : new Error(String(err));
            settle(() => void box.terminate(failure).then(() => reject(failure)));
          }
        } else if (msg.kind === "error") {
          const failure = reconstructError(msg.name, msg.message);
          settle(() => void box.terminate(failure).then(() => reject(failure)));
        }
      });
    });
    return box;
  }

  get inspected(): InspectedBundle | undefined {
    return this.helloInfo;
  }

  /** Command descriptors exposed by this Worker plugin statically or during `activate(ctx)`. */
  get commands(): Readonly<Record<string, WorkerCommandDescriptor>> {
    return Object.freeze(Object.fromEntries(this.registeredCommands));
  }

  /** Stage 2: binds a live Cordis `Context`, streams declared services/sources, and runs the plugin's `apply(ctx)`. */
  async activate(ctx: Context, extraInject: readonly string[] = []): Promise<void> {
    if (this.dead) throw this.termReason ?? new SandboxError(`${this.name} is terminated`);
    this.ctx = ctx;
    const { required, optional, all } = splitInject(this.helloInfo?.inject, extraInject);
    const domains: Record<string, unknown> = {};
    for (const svc of all.filter((s) => s.startsWith("domain."))) {
      const raw: unknown = ctx.get(svc, false);
      const encoded = serializeDomain(raw);
      if (!encoded) continue;
      domains[svc] = encoded;
      if (isHostSource(raw)) {
        this.cleanups.push(raw.subscribe(() => this.pushSource(svc, raw.getSnapshot())));
      } else if (raw !== null && typeof raw === "object") {
        const recordObj = raw as Record<string, unknown>;
        for (const member of Object.values(recordObj)) {
          if (isHostSource(member)) {
            this.cleanups.push(
              member.subscribe(() => {
                const snap: Record<string, unknown> = {};
                for (const [fk, fm] of Object.entries(recordObj)) {
                  if (isHostSource(fm)) snap[fk] = fm.getSnapshot();
                }
                this.pushSource(svc, snap);
              }),
            );
          }
        }
      }
    }

    const city = ctx.get("city", false) as HostCity | undefined;
    const citySnap = city ? city.now() : undefined;
    if (city?.source) {
      this.cleanups.push(
        city.source.subscribe(() => {
          if (!this.dead) this.transport.send({ kind: "city", value: encodeWire(city.source?.getSnapshot()) });
        }),
      );
    }

    const clock = ctx.get("clock", false) as HostClock | undefined;
    const clockOffsetMs = clock ? clock.now() - Date.now() : 0;
    const zoneOffsetMin = clock ? clock.zone() : -new Date().getTimezoneOffset();
    const daySnap = clock?.day ? clock.day.getSnapshot() : undefined;
    if (clock?.day) {
      this.cleanups.push(
        clock.day.subscribe(() => {
          if (!this.dead) this.transport.send({ kind: "day", value: encodeWire(clock.day?.getSnapshot()) });
        }),
      );
    }

    const files = ctx.get("files", false) as HostFiles | undefined;
    if (files?.watch) {
      this.cleanups.push(
        files.watch((cid) => {
          if (!this.dead) this.transport.send({ kind: "files/changed", cid });
        }),
      );
    }

    const onEvent = Reflect.get(ctx, "on", ctx) as (name: string, fn: (...args: unknown[]) => void) => () => boolean;
    const offBatch = Reflect.apply(onEvent, ctx, [
      "store/batch",
      (headers: unknown) => {
        if (!this.dead && Array.isArray(headers)) {
          this.transport.send({ kind: "batch", headers: encodeWire(headers) });
        }
      },
    ]);
    this.cleanups.push(() => offBatch());

    const offSvc = Reflect.apply(onEvent, ctx, [
      "services/changed",
      (service: unknown) => {
        if (this.dead) return;
        const name = String(service);
        const available = Boolean(ctx.get(`svc.${name}`, false));
        this.transport.send({ kind: "services/changed", service: name, available });
      },
    ]);
    this.cleanups.push(() => offSvc());

    const availableServices = all.filter((s) => Boolean(ctx.get(s, false)));

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const watchdog = setTimeout(() => {
        const err = new SandboxError(`${this.name} timed out after ${this.timeoutMs}ms`);
        settle(() => void this.terminate(err).then(() => reject(err)));
      }, this.timeoutMs);
      const settle = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        this.pendingPhase = undefined;
        clearTimeout(watchdog);
        fn();
      };
      this.pendingPhase = (err) => {
        settle(() => reject(err));
      };
      this.transport.onMessage((msg) => {
        if (msg.kind === "log" && typeof msg.line === "string") {
          this.print(msg.line);
        } else if (msg.kind === "ready") {
          settle(resolve);
        } else if (msg.kind === "error") {
          const failure = reconstructError(msg.name, msg.message);
          settle(() => void this.terminate(failure).then(() => reject(failure)));
        } else if (msg.kind === "rpc") {
          void this.handleRpc(Number(msg.id), String(msg.op), (decodeWire(msg.payload) ?? {}) as Record<string, unknown>);
        } else if (msg.kind === "slot.update") {
          const slot = String(msg.slot);
          this.slots.get(slot)?.set(reviveView(msg.view, slot, (s, cb, args) => this.invokeCallback(s, cb, args)));
        } else if (msg.kind === "nav") {
          const nav = this.slotNav.get(String(msg.slot));
          nav?.go?.(String(msg.to ?? ""));
        } else if (msg.kind === "ack") {
          const timer = this.pendingAcks.get(Number(msg.seq));
          if (timer !== undefined) {
            clearTimeout(timer);
            this.pendingAcks.delete(Number(msg.seq));
          }
        } else if (msg.kind === "cb.reply") {
          const entry = this.pendingCbs.get(Number(msg.id));
          if (!entry) return;
          clearTimeout(entry.timer);
          this.pendingCbs.delete(Number(msg.id));
          if (msg.ok) entry.resolve(decodeWire(msg.value));
          else entry.reject(reconstructError(msg.name, msg.message));
        } else if (msg.kind === "cmd.reply") {
          const entry = this.pendingCmds.get(Number(msg.id));
          if (!entry) return;
          clearTimeout(entry.timer);
          this.pendingCmds.delete(Number(msg.id));
          if (msg.ok) entry.resolve(decodeWire(msg.value));
          else entry.reject(reconstructError(msg.name, msg.message));
        }
      });
      this.transport.send({
        kind: "init",
        domains,
        city: citySnap !== undefined ? encodeWire(citySnap) : undefined,
        clockOffsetMs,
        zoneOffsetMin,
        day: daySnap !== undefined ? encodeWire(daySnap) : undefined,
        declaredServices: required,
        optionalServices: optional,
        availableServices,
      });
    });
  }

  /** Spawns the Worker sandbox, bridges host services/sources/slots over MessagePort, and awaits `apply(ctx)`. */
  static async start(ctx: Context, name: string, source: string, options: WorkerSandboxOptions = {}): Promise<WorkerSandbox> {
    const print = options.print ?? ((line: string) => ctx.logger("apps").info(line));
    const box = await WorkerSandbox.evaluate(name, source, { ...options, print });
    await box.activate(ctx, options.inject ?? []);
    return box;
  }

  private pushSource(name: string, snapshot: unknown): void {
    if (this.dead) return;
    const seq = this.seq++;
    this.pendingAcks.set(
      seq,
      setTimeout(() => {
        this.pendingAcks.delete(seq);
        void this.terminate(new SandboxError(`${this.name} timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs),
    );
    this.transport.send({ kind: "source", seq, name, value: encodeWire(snapshot) });
  }

  /** Invokes a view event callback inside the Worker with preemptive watchdog enforcement. */
  invokeCallback(slot: string, cb: number, args: readonly unknown[]): Promise<unknown> {
    if (this.dead) return Promise.reject(this.termReason ?? new SandboxError(`${this.name} is terminated`));
    const id = this.seq++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCbs.delete(id);
        const err = new SandboxError(`${this.name} callback timed out after ${this.timeoutMs}ms`);
        void this.terminate(err).then(() => reject(err));
      }, this.timeoutMs);
      this.pendingCbs.set(id, { resolve, reject, timer });
      this.transport.send({ kind: "cb", id, slot, cb, args: encodeWire(args) });
    });
  }

  /** Invokes a registered Worker command over MessagePort with preemptive watchdog enforcement. */
  invokeCommand(command: string, args: unknown = {}): Promise<unknown> {
    if (this.dead) return Promise.reject(this.termReason ?? new SandboxError(`${this.name} is terminated`));
    let encodedArgs: unknown;
    try {
      validateCommandArgs(args, `${this.name}.commands.${command}`);
      encodedArgs = encodeWire(args);
    } catch (err) {
      return Promise.reject(err instanceof SandboxError ? err : new SandboxError(err instanceof Error ? err.message : String(err)));
    }
    const id = this.seq++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCmds.delete(id);
        const err = new SandboxError(`${this.name} command ${command} timed out after ${this.timeoutMs}ms`);
        void this.terminate(err).then(() => reject(err));
      }, this.timeoutMs);
      this.pendingCmds.set(id, { resolve, reject, timer });
      this.transport.send({ kind: "cmd", id, command, args: encodedArgs });
    });
  }

  private svc<T>(name: string): T {
    const found = this.ctx?.get(name, false) as T | undefined;
    if (!found) throw new SandboxError(`service ${name} is not available`);
    return found;
  }

  private async handleRpc(id: number, op: string, payload: Record<string, unknown>): Promise<void> {
    if (this.dead) return;
    try {
      const value = await this.dispatch(op, payload);
      if (!this.dead) this.transport.send({ kind: "reply", id, ok: true, value: encodeWire(value) });
    } catch (err) {
      if (!this.dead) {
        const e = err instanceof Error ? err : new Error(String(err));
        const meta =
          typeof err === "object" && err !== null ? (err as { word?: unknown; nextStep?: unknown; service?: unknown }) : undefined;
        this.transport.send({
          kind: "reply",
          id,
          ok: false,
          name: e.name,
          message: e.message,
          ...(typeof meta?.word === "string" ? { word: meta.word } : {}),
          ...(typeof meta?.nextStep === "string" ? { nextStep: meta.nextStep } : {}),
          ...(typeof meta?.service === "string" ? { service: meta.service } : {}),
        });
      }
    }
  }

  private async dispatch(op: string, payload: Record<string, unknown>): Promise<unknown> {
    const ctx = this.ctx;
    if (!ctx) throw new SandboxError(`${this.name} is not active`);
    switch (op) {
      case "data.read":
        return this.svc<HostData>("data").read(String(payload.type));
      case "data.write":
        await this.svc<HostData>("data").write(String(payload.type), String(payload.key), payload.value as ValueMap);
        return null;
      case "data.remove":
        await this.svc<HostData>("data").remove(String(payload.type), String(payload.key));
        return null;
      case "keys.sign":
        return this.svc<HostKeys>("keys").sign(payload.input as RecordInput, payload.body as ValueMap | undefined);
      case "store.query":
        return this.svc<HostStore>("store").query((payload.q ?? {}) as Record<string, unknown>);
      case "store.localQuery": {
        const store = this.svc<HostStore>("store");
        return store.localQuery
          ? store.localQuery((payload.q ?? {}) as Record<string, unknown>)
          : store.query((payload.q ?? {}) as Record<string, unknown>);
      }
      case "store.localQueryMany": {
        const store = this.svc<HostStore>("store");
        const reads = Array.isArray(payload.reads) ? (payload.reads as Record<string, unknown>[]) : [];
        const batches = await Promise.all(reads.map((q) => (store.localQuery ? store.localQuery(q) : store.query(q))));
        return batches.flat();
      }
      case "store.write":
        return this.svc<HostStore>("store").write(payload.input as Record<string, unknown>);
      case "store.remove":
        return this.svc<HostStore>("store").remove(payload.input as Record<string, unknown>);
      case "store.verify":
        return this.svc<HostStore>("store").verify(payload.header as Header);
      case "city.refresh":
        return this.svc<HostCity>("city").refresh(payload.options);
      case "city.settled":
        return this.svc<HostCity>("city").settled();
      case "files.put":
        return this.svc<HostFiles>("files").put(payload.bytes as Uint8Array, String(payload.type));
      case "files.read":
        return this.svc<HostFiles>("files").read(String(payload.cid));
      case "files.state":
        return this.svc<HostFiles>("files").state(String(payload.cid));
      case "garden.find":
        return this.svc<HostGarden>("garden").find(String(payload.name));
      case "garden.of":
        return this.svc<HostGarden>("garden").of(String(payload.did));
      case "garden.mine":
        return this.svc<HostGarden>("garden").mine();
      case "svc.call":
        return this.svc<HostServiceBridge>(String(payload.service)).call(String(payload.call), (payload.input ?? {}) as ValueMap);
      case "slot.register": {
        const slot = String(payload.slot);
        const views = this.svc<HostViews>("views");
        const view = reviveView(payload.view, slot, (s, cb, args) => this.invokeCallback(s, cb, args));
        const existing = this.slots.get(slot);
        if (existing) {
          existing.set(view);
          return null;
        }
        const state = makeCell(view);
        const navState: { path: string; go?: (path: string) => void } = { path: "" };
        this.slotNav.set(slot, navState);
        const stopReg = views.register(slot, (props) => {
          if (typeof props.go === "function") navState.go = props.go as (path: string) => void;
          const nextPath = typeof props.path === "string" ? props.path : "";
          if (nextPath !== navState.path) {
            navState.path = nextPath;
            if (!this.dead) this.transport.send({ kind: "route", path: nextPath });
          }
          return state.getSnapshot();
        });
        const stopWatch = state.subscribe(() => views.refresh());
        this.slots.set(slot, state);
        this.cleanups.push(() => {
          stopWatch();
          stopReg();
          this.slots.delete(slot);
          this.slotNav.delete(slot);
        });
        return null;
      }
      case "slot.fill": {
        const slot = String(payload.slot);
        if (slot !== "app.page" && !grantedSlots(ctx).includes(slot)) {
          throw new SandboxError(`${this.name} is not granted slot ${slot}`);
        }
        const views = this.svc<HostViews>("views");
        const view = reviveView(payload.view, slot, (s, cb, args) => this.invokeCallback(s, cb, args));
        const existing = this.slots.get(slot);
        if (existing) {
          existing.set(view);
          return null;
        }
        const state = makeCell(view);
        const stop = views.fill(slot, state);
        this.slots.set(slot, state);
        this.cleanups.push(() => {
          this.slots.delete(slot);
          stop();
        });
        return null;
      }
      case "views.refresh":
        (ctx.get("views", false) as HostViews | undefined)?.refresh();
        return null;
      case "commands.register": {
        const parsed = parseWorkerCommands(payload.commands);
        if (parsed) {
          for (const [ck, cdesc] of Object.entries(parsed)) this.registeredCommands.set(ck, cdesc);
        }
        return null;
      }
      default:
        throw new SandboxError(`unsupported worker operation ${op}`);
    }
  }

  /** Preemptively terminates the Worker sandbox, closes its transport, and unmounts all slot/source bindings. */
  terminate(reason?: Error): Promise<void> {
    if (this.killing) return this.killing;
    this.dead = true;
    for (const timer of this.pendingAcks.values()) clearTimeout(timer);
    this.pendingAcks.clear();
    const err = reason ?? new SandboxError(`${this.name} terminated`);
    if (err instanceof SandboxError) this.termReason = err;
    const cbs = [...this.pendingCbs.values()];
    this.pendingCbs.clear();
    for (const pending of cbs) clearTimeout(pending.timer);
    const cmds = [...this.pendingCmds.values()];
    this.pendingCmds.clear();
    for (const pending of cmds) clearTimeout(pending.timer);
    const phaseReject = this.pendingPhase;
    this.pendingPhase = undefined;
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    this.killing = this.transport.terminate().finally(() => {
      phaseReject?.(err);
      for (const pending of cbs) pending.reject(err);
      for (const pending of cmds) pending.reject(err);
    });
    return this.killing;
  }
}

const GUEST_BUILTINS: ReadonlySet<string> = new Set(["commands", "random"]);

/** Prepares a two-stage third-party Worker plugin so Cordis receives its declared `inject` before `apply(ctx)` runs. */
export async function prepareWorkerPlugin(name: string, source: string, options: WorkerSandboxOptions = {}): Promise<PreparedWorkerPlugin> {
  const box = await WorkerSandbox.evaluate(name, source, options);
  const inspected = box.inspected;
  const { required } = splitInject(inspected?.inject, options.inject ?? []);
  const hostRequired = required.filter((svc) => !GUEST_BUILTINS.has(svc));
  const plugin: Component.Object = {
    name,
    ...(hostRequired.length > 0 ? { inject: hostRequired } : {}),
    async apply(ctx: Context) {
      await box.activate(ctx, options.inject ?? []);
      ctx.effect(
        () => () => {
          void box.terminate();
        },
        `worker.${name}`,
      );
    },
  };
  return {
    plugin,
    inject: inspected?.inject,
    types: inspected?.types ?? [],
    commands: () => box.commands,
    invokeCommand: (command: string, args: unknown = {}) => box.invokeCommand(command, args),
    dispose: () => box.terminate(),
  };
}

/** Wraps a third-party bundle string as a Cordis plugin running inside an isolated WorkerSandbox. */
export function createWorkerPlugin(name: string, source: string, options: WorkerSandboxOptions = {}): Component.Object {
  return {
    name,
    ...(options.inject ? { inject: [...options.inject] } : {}),
    async apply(ctx: Context) {
      const box = await WorkerSandbox.start(ctx, name, source, options);
      ctx.effect(
        () => () => {
          void box.terminate();
        },
        `worker.${name}`,
      );
    },
  };
}
