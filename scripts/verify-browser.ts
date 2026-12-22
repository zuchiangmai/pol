import { type ChildProcess, spawn } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createTcpServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, extname, isAbsolute, join, resolve, sep } from "node:path";
import type { Readable, Writable } from "node:stream";
import type { Layer } from "@pol/boot";
import { createServer as createViteServer, type ViteDevServer, build as viteBuild } from "vite";

export type VerifyBrowserMode = "pwa" | "dev";

export interface VerifyBrowserOptions {
  readonly mode: VerifyBrowserMode;
  readonly url: string | undefined;
  readonly chrome: string | undefined;
  readonly offlineReload: boolean;
  readonly screenshotDir: string | undefined;
  readonly ariaOut: string | undefined;
  readonly ariaExpect: string | undefined;
  readonly timeoutMs: number;
}

export interface VerifyStackPorts {
  readonly hostPort: number;
  readonly dirPort: number;
  readonly webPort: number;
}

export interface CdpMessage {
  readonly id?: number;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly code?: number; readonly message?: string };
  readonly sessionId?: string;
}

export interface CdpAxValue {
  readonly type?: string;
  readonly value?: unknown;
}

export interface CdpAxProperty {
  readonly name: string;
  readonly value?: CdpAxValue;
}

export interface CdpAxNode {
  readonly nodeId: string;
  readonly ignored?: boolean;
  readonly ignoredReasons?: readonly CdpAxProperty[];
  readonly role?: CdpAxValue;
  readonly chromeRole?: CdpAxValue;
  readonly name?: CdpAxValue;
  readonly value?: CdpAxValue;
  readonly childIds?: readonly string[];
  readonly parentId?: string;
  readonly properties?: readonly CdpAxProperty[];
}

export interface PwaRequestInput {
  readonly method?: string;
  readonly url?: string;
  readonly headers?: Readonly<Record<string, string | readonly string[] | undefined>>;
  readonly body?: Uint8Array | Buffer;
}

export interface PwaResponseOutput {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Buffer;
}

export interface PwaStaticServerOptions {
  readonly distDir: string;
  readonly hostOrigin: string;
  readonly dirOrigin?: string;
  readonly isOffline: () => boolean;
  readonly proxyFetch?: typeof fetch;
}

export interface PwaStaticServer {
  readonly server: Server;
  listen(port: number, host?: string): Promise<number>;
  close(): Promise<void>;
}

export interface ViewportProfile {
  readonly id: string;
  readonly label: string;
  readonly width: number;
  readonly height: number;
  readonly mobile: boolean;
  readonly colorScheme: "light" | "dark";
}

export interface LayoutAuditReport {
  readonly horizontalOverflowPx: number;
  readonly brokenImages: readonly string[];
  readonly zeroSizeControls: readonly string[];
  readonly hasObjectObjectText: boolean;
}

export interface ViewportAuditResult {
  readonly profile: ViewportProfile;
  readonly layout: LayoutAuditReport;
  readonly ariaSnapshot: string;
  readonly screenshotPath: string | undefined;
}

export interface VerifyBrowserResult {
  readonly mode: VerifyBrowserMode;
  readonly origin: string;
  readonly audits: readonly ViewportAuditResult[];
  readonly offlineAudit: ViewportAuditResult | undefined;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_CDP_BUFFER_BYTES = 64 * 1024 * 1024;

export const VIEWPORT_PROFILES: readonly ViewportProfile[] = [
  { id: "desktop-light", label: "Desktop 1280x800 light", width: 1280, height: 800, mobile: false, colorScheme: "light" },
  { id: "desktop-dark", label: "Desktop 1280x800 dark", width: 1280, height: 800, mobile: false, colorScheme: "dark" },
  { id: "mobile-light", label: "Mobile 390x844 light", width: 390, height: 844, mobile: true, colorScheme: "light" },
];

const MACOS_CHROME_CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
] as const;

const PATH_CHROME_CANDIDATES = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"] as const;

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".ttf": "font/ttf",
  ".bcmap": "application/octet-stream",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

const NO_CACHE_PATHS = new Set(["/", "/index.html", "/sw.js", "/precache.json", "/version.json"]);
const HASHED_ASSET_RE = /-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/i;
const STATIC_ASSET_EXT_RE = /\.(?:html|webmanifest|json|css|js|mjs|wasm|png|svg|ico|pfb|ttf|bcmap|txt|xml|map|webp|woff2)$/i;

const STRUCTURAL_ARIA_ROLES = new Set([
  "",
  "none",
  "presentation",
  "generic",
  "genericcontainer",
  "div",
  "span",
  "section",
  "html",
  "body",
  "unknown",
]);

const SKIPPED_ARIA_ROLES = new Set(["inlinetextbox", "linebreak"]);

const NAME_FROM_CONTENT_ROLES = new Set([
  "button",
  "link",
  "heading",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "option",
  "checkbox",
  "radio",
  "switch",
  "treeitem",
  "cell",
  "gridcell",
  "columnheader",
  "rowheader",
  "tooltip",
]);

const VALUE_INPUT_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton", "slider"]);

const SEMANTIC_LANDMARK_OR_CONTROL_RE =
  /^\s*-\s+(?:main|navigation|banner|contentinfo|complementary|region|dialog|alertdialog|form|button|link|heading|textbox|searchbox|combobox|checkbox|switch|tab|list)\b/m;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isWritableStream(value: unknown): value is Writable {
  return typeof value === "object" && value !== null && "write" in value && typeof value.write === "function";
}

function isReadableStream(value: unknown): value is Readable {
  return (
    typeof value === "object" &&
    value !== null &&
    "on" in value &&
    typeof value.on === "function" &&
    "setEncoding" in value &&
    typeof value.setEncoding === "function"
  );
}

function readNextFlagValue(argv: readonly string[], index: number, flag: string): string {
  const next = argv[index + 1];
  if (next === undefined || next.startsWith("--")) {
    throw new Error(`Missing value for ${flag}`);
  }
  return next;
}

export function parseVerifyBrowserArgs(argv: readonly string[]): VerifyBrowserOptions {
  let mode: VerifyBrowserMode = "pwa";
  let url: string | undefined;
  let chrome: string | undefined;
  let explicitOfflineReload: boolean | undefined;
  let screenshotDir: string | undefined;
  let ariaOut: string | undefined;
  let ariaExpect: string | undefined;
  let timeoutMs = DEFAULT_TIMEOUT_MS;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === "--mode") {
      const raw = readNextFlagValue(argv, i, "--mode");
      if (raw !== "pwa" && raw !== "dev") {
        throw new Error(`Invalid --mode "${raw}" (expected "pwa" or "dev")`);
      }
      mode = raw;
      i += 1;
    } else if (arg === "--url") {
      const raw = readNextFlagValue(argv, i, "--url").trim();
      if (!/^https?:\/\//i.test(raw)) {
        throw new Error(`Invalid --url "${raw}" (expected http:// or https:// URL)`);
      }
      url = raw;
      i += 1;
    } else if (arg === "--chrome") {
      chrome = readNextFlagValue(argv, i, "--chrome");
      i += 1;
    } else if (arg === "--offline-reload") {
      explicitOfflineReload = true;
    } else if (arg === "--no-offline-reload") {
      explicitOfflineReload = false;
    } else if (arg === "--screenshot-dir") {
      screenshotDir = readNextFlagValue(argv, i, "--screenshot-dir");
      i += 1;
    } else if (arg === "--aria-out") {
      ariaOut = readNextFlagValue(argv, i, "--aria-out");
      i += 1;
    } else if (arg === "--aria-expect") {
      ariaExpect = readNextFlagValue(argv, i, "--aria-expect");
      i += 1;
    } else if (arg === "--timeout-ms") {
      const raw = readNextFlagValue(argv, i, "--timeout-ms");
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`Invalid --timeout-ms "${raw}" (expected positive number)`);
      }
      timeoutMs = Math.floor(parsed);
      i += 1;
    } else {
      throw new Error(`Unknown argument "${arg}"`);
    }
  }

  return {
    mode,
    url,
    chrome,
    offlineReload: explicitOfflineReload ?? mode === "pwa",
    screenshotDir,
    ariaOut,
    ariaExpect,
    timeoutMs,
  };
}

export function buildVerifyDevPatchLayer(dataDir: string, ports: VerifyStackPorts): Layer {
  const dirUrl = `http://127.0.0.1:${ports.dirPort}`;
  const webOrigin = `http://127.0.0.1:${ports.webPort}`;
  return {
    source: "pol-verify-browser",
    patches: [
      { op: "config", id: "http", config: { port: ports.hostPort, hostname: "127.0.0.1" } },
      {
        op: "config",
        id: "devdir",
        config: { port: ports.dirPort, hostname: "127.0.0.1", file: join(dataDir, "directory.jsonl") },
      },
      { op: "config", id: "did", config: { data: dataDir, directory: dirUrl, dev: true } },
      { op: "config", id: "records", config: { data: dataDir } },
      { op: "config", id: "auth", config: { loginPage: `${webOrigin}/login` } },
      {
        op: "config",
        id: "cities",
        config: { keyFile: join(dataDir, "city.json"), create: true, endpoint: webOrigin, admit: "open" },
      },
    ],
  };
}

function isExecutableFile(candidate: string): boolean {
  try {
    if (!statSync(candidate, { throwIfNoEntry: false })?.isFile()) return false;
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findInPath(binaryName: string, pathEnv: string | undefined): string | undefined {
  if (!pathEnv) return undefined;
  for (const segment of pathEnv.split(delimiter)) {
    const dir = segment.trim();
    if (!dir) continue;
    const full = join(dir, binaryName);
    if (isExecutableFile(full)) return full;
  }
  return undefined;
}

function resolveChromeCandidate(raw: string, pathEnv: string | undefined): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.includes("/") || trimmed.includes("\\") || isAbsolute(trimmed)) {
    return isExecutableFile(trimmed) ? trimmed : undefined;
  }
  if (isExecutableFile(trimmed)) return trimmed;
  return findInPath(trimmed, pathEnv);
}

export function findChromeBinary(explicit?: string, env: NodeJS.ProcessEnv = process.env): string {
  if (explicit !== undefined && explicit.trim().length > 0) {
    const found = resolveChromeCandidate(explicit, env.PATH);
    if (!found) throw new Error(`Chrome binary not found or not executable: ${explicit}`);
    return found;
  }

  const envChrome = env.POL_CHROME_BIN;
  if (envChrome !== undefined && envChrome.trim().length > 0) {
    const found = resolveChromeCandidate(envChrome, env.PATH);
    if (!found) throw new Error(`Chrome binary from POL_CHROME_BIN not found or not executable: ${envChrome}`);
    return found;
  }

  for (const macPath of MACOS_CHROME_CANDIDATES) {
    if (isExecutableFile(macPath)) return macPath;
  }

  for (const name of PATH_CHROME_CANDIDATES) {
    const found = findInPath(name, env.PATH);
    if (found) return found;
  }

  throw new Error(
    "Unable to locate a Chrome or Chromium executable (set --chrome <path> or POL_CHROME_BIN, or install Google Chrome / Chromium)",
  );
}

export function buildChromeArgs(userDataDir: string, extra?: { readonly noSandbox?: boolean }): string[] {
  return [
    "--headless",
    "--remote-debugging-pipe",
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-sync",
    "--disable-dev-shm-usage",
    "--mute-audio",
    "--hide-scrollbars",
    ...(extra?.noSandbox ? ["--no-sandbox"] : []),
    "about:blank",
  ];
}

function parseCdpMessage(raw: string): CdpMessage | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;

  const id = typeof parsed.id === "number" ? parsed.id : undefined;
  const method = typeof parsed.method === "string" ? parsed.method : undefined;
  const params = isRecord(parsed.params) ? parsed.params : undefined;
  const result = isRecord(parsed.result) ? parsed.result : undefined;
  const sessionId = typeof parsed.sessionId === "string" ? parsed.sessionId : undefined;

  let error: { readonly code?: number; readonly message?: string } | undefined;
  if (isRecord(parsed.error)) {
    const code = typeof parsed.error.code === "number" ? parsed.error.code : undefined;
    const message = typeof parsed.error.message === "string" ? parsed.error.message : undefined;
    error = {
      ...(code !== undefined ? { code } : {}),
      ...(message !== undefined ? { message } : {}),
    };
  }

  return {
    ...(id !== undefined ? { id } : {}),
    ...(method !== undefined ? { method } : {}),
    ...(params !== undefined ? { params } : {}),
    ...(result !== undefined ? { result } : {}),
    ...(error !== undefined ? { error } : {}),
    ...(sessionId !== undefined ? { sessionId } : {}),
  };
}

export class CdpPipe {
  private nextId = 1;
  private readonly waiting = new Map<
    number,
    {
      readonly method: string;
      readonly resolve: (result: Record<string, unknown>) => void;
      readonly reject: (err: Error) => void;
    }
  >();
  private readonly listeners = new Set<(message: CdpMessage) => void>();
  private readonly closeWaiters = new Set<(err: Error) => void>();
  private readonly out: Writable;
  private buffer = "";
  private closedError: Error | undefined;

  constructor(out: Writable, input: Readable) {
    this.out = out;
    input.setEncoding("utf8");
    input.on("data", (chunk: string | Buffer) => {
      this.buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      for (let nul = this.buffer.indexOf("\0"); nul >= 0; nul = this.buffer.indexOf("\0")) {
        const frame = this.buffer.slice(0, nul);
        this.buffer = this.buffer.slice(nul + 1);
        if (frame.length === 0) continue;
        const message = parseCdpMessage(frame);
        if (message) this.dispatch(message);
      }
      if (this.buffer.length > MAX_CDP_BUFFER_BYTES) {
        this.close(new Error("CDP pipe exceeded maximum frame buffer size"));
      }
    });
    input.on("close", () => this.close(new Error("CDP pipe input stream closed")));
    input.on("error", (err: Error) => this.close(new Error(`CDP pipe input error: ${err.message}`)));
    out.on("error", (err: Error) => this.close(new Error(`CDP pipe output error: ${err.message}`)));
  }

  private dispatch(message: CdpMessage): void {
    if (message.id !== undefined) {
      const pending = this.waiting.get(message.id);
      if (!pending) return;
      this.waiting.delete(message.id);
      if (message.error) {
        pending.reject(new Error(`CDP ${pending.method} error: ${message.error.message ?? "unknown error"}`));
      } else {
        pending.resolve(message.result ?? {});
      }
      return;
    }
    for (const listener of [...this.listeners]) {
      listener(message);
    }
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
    if (this.closedError) return Promise.reject(this.closedError);
    const id = this.nextId++;
    return new Promise((resolveResult, rejectResult) => {
      this.waiting.set(id, { method, resolve: resolveResult, reject: rejectResult });
      const payload = JSON.stringify({
        id,
        method,
        params,
        ...(sessionId !== undefined ? { sessionId } : {}),
      });
      this.out.write(`${payload}\0`);
    });
  }

  on(listener: (message: CdpMessage) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  once(predicate: (message: CdpMessage) => boolean, timeoutMs?: number): Promise<CdpMessage> {
    if (this.closedError) return Promise.reject(this.closedError);
    return new Promise((resolveMessage, rejectMessage) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = (): void => {
        off();
        this.closeWaiters.delete(onClosed);
        if (timer !== undefined) clearTimeout(timer);
      };
      const onClosed = (err: Error): void => {
        cleanup();
        rejectMessage(err);
      };
      const off = this.on((message) => {
        if (!predicate(message)) return;
        cleanup();
        resolveMessage(message);
      });
      this.closeWaiters.add(onClosed);
      if (timeoutMs !== undefined && timeoutMs > 0) {
        timer = setTimeout(() => {
          cleanup();
          rejectMessage(new Error(`Timed out after ${timeoutMs}ms waiting for CDP event`));
        }, timeoutMs);
      }
    });
  }

  close(err: Error = new Error("CDP pipe closed")): void {
    if (this.closedError) return;
    this.closedError = err;
    for (const pending of this.waiting.values()) {
      pending.reject(err);
    }
    this.waiting.clear();
    for (const waiter of [...this.closeWaiters]) {
      waiter(err);
    }
    this.closeWaiters.clear();
  }
}

type AriaTreeItem =
  | {
      readonly kind: "text";
      readonly text: string;
    }
  | {
      readonly kind: "element";
      readonly role: string;
      readonly name: string;
      readonly attrs: readonly string[];
      readonly value: string | undefined;
      readonly children: readonly AriaTreeItem[];
    };

function cleanAriaText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

function stringOfAxValue(val: CdpAxValue | undefined): string {
  if (!val || val.value === undefined || val.value === null) return "";
  if (typeof val.value === "string") return cleanAriaText(val.value);
  if (typeof val.value === "number" || typeof val.value === "boolean") return String(val.value);
  return "";
}

function extractAriaAttrs(properties: readonly CdpAxProperty[] | undefined): string[] {
  if (!properties || properties.length === 0) return [];
  const byName = new Map<string, unknown>();
  for (const prop of properties) {
    byName.set(prop.name, prop.value?.value);
  }

  const attrs: string[] = [];
  const level = byName.get("level");
  if ((typeof level === "number" && Number.isFinite(level)) || (typeof level === "string" && level.length > 0)) {
    attrs.push(`level=${String(level)}`);
  }

  const checked = byName.get("checked");
  if (checked === true || checked === "true") attrs.push("checked");
  else if (checked === "mixed") attrs.push("checked=mixed");

  const pressed = byName.get("pressed");
  if (pressed === true || pressed === "true") attrs.push("pressed");
  else if (pressed === "mixed") attrs.push("pressed=mixed");

  if (byName.get("expanded") === true || byName.get("expanded") === "true") attrs.push("expanded");
  if (byName.get("selected") === true || byName.get("selected") === "true") attrs.push("selected");
  if (byName.get("disabled") === true || byName.get("disabled") === "true") attrs.push("disabled");
  if (byName.get("readonly") === true || byName.get("readonly") === "true") attrs.push("readonly");
  if (byName.get("required") === true || byName.get("required") === "true") attrs.push("required");

  return attrs;
}

function isHiddenIgnoredReason(reasons: readonly CdpAxProperty[] | undefined): boolean {
  if (!reasons) return false;
  for (const reason of reasons) {
    if (
      reason.name === "ariaHiddenElement" ||
      reason.name === "ariaHiddenSubtree" ||
      reason.name === "notRendered" ||
      reason.name === "notVisible"
    ) {
      if (reason.value?.value !== false) return true;
    }
  }
  return false;
}

function buildAriaItems(nodeId: string, byId: ReadonlyMap<string, CdpAxNode>, visited: Set<string>): AriaTreeItem[] {
  if (visited.has(nodeId)) return [];
  const node = byId.get(nodeId);
  if (!node) return [];
  visited.add(nodeId);

  const rawRole = stringOfAxValue(node.role) || stringOfAxValue(node.chromeRole);
  const role = rawRole.toLowerCase();

  if (SKIPPED_ARIA_ROLES.has(role)) return [];

  const collectChildren = (): AriaTreeItem[] => {
    const out: AriaTreeItem[] = [];
    for (const childId of node.childIds ?? []) {
      out.push(...buildAriaItems(childId, byId, visited));
    }
    return out;
  };

  if (node.ignored === true) {
    if (isHiddenIgnoredReason(node.ignoredReasons)) return [];
    if (STRUCTURAL_ARIA_ROLES.has(role) || role === "rootwebarea" || role === "webarea") {
      return collectChildren();
    }
    return [];
  }

  if (role === "rootwebarea" || role === "webarea") {
    return collectChildren();
  }

  if (role === "statictext") {
    const text = stringOfAxValue(node.name) || stringOfAxValue(node.value);
    return text.length > 0 ? [{ kind: "text", text }] : [];
  }

  const name = stringOfAxValue(node.name);
  let children = collectChildren();

  if (STRUCTURAL_ARIA_ROLES.has(role) && name.length === 0) {
    return children;
  }

  if (NAME_FROM_CONTENT_ROLES.has(role) && name.length > 0 && children.length > 0) {
    const allText = children.every((child) => child.kind === "text");
    if (allText) {
      const combined = cleanAriaText(children.map((child) => (child.kind === "text" ? child.text : "")).join(" "));
      if (combined === name || name.includes(combined)) {
        children = [];
      }
    }
  }

  const attrs = extractAriaAttrs(node.properties);
  const rawVal = VALUE_INPUT_ROLES.has(role) ? stringOfAxValue(node.value) : "";
  const value = rawVal.length > 0 ? rawVal : undefined;

  return [
    {
      kind: "element",
      role: role || "generic",
      name,
      attrs,
      value,
      children,
    },
  ];
}

function renderAriaItems(items: readonly AriaTreeItem[], depth: number, lines: string[]): void {
  const pad = "  ".repeat(depth);
  for (const item of items) {
    if (item.kind === "text") {
      lines.push(`${pad}- text ${JSON.stringify(item.text)}`);
      continue;
    }
    const namePart = item.name.length > 0 ? ` ${JSON.stringify(item.name)}` : "";
    const attrPart = item.attrs.map((attr) => ` [${attr}]`).join("");
    const header = `${item.role}${namePart}${attrPart}`;
    if (item.children.length > 0) {
      lines.push(`${pad}- ${header}:`);
      renderAriaItems(item.children, depth + 1, lines);
    } else if (item.value !== undefined) {
      lines.push(`${pad}- ${header}: ${JSON.stringify(item.value)}`);
    } else {
      lines.push(`${pad}- ${header}`);
    }
  }
}

export function formatAriaSnapshot(nodes: readonly CdpAxNode[]): string {
  if (nodes.length === 0) return "";
  const byId = new Map<string, CdpAxNode>();
  const referencedAsChild = new Set<string>();
  for (const node of nodes) {
    byId.set(node.nodeId, node);
    for (const childId of node.childIds ?? []) {
      referencedAsChild.add(childId);
    }
  }

  const rootIds: string[] = [];
  for (const node of nodes) {
    if (!referencedAsChild.has(node.nodeId)) {
      rootIds.push(node.nodeId);
    }
  }
  if (rootIds.length === 0 && nodes[0]) {
    rootIds.push(nodes[0].nodeId);
  }

  const visited = new Set<string>();
  const items: AriaTreeItem[] = [];
  for (const rootId of rootIds) {
    items.push(...buildAriaItems(rootId, byId, visited));
  }

  const lines: string[] = [];
  renderAriaItems(items, 0, lines);
  return lines.join("\n");
}

interface ParsedAriaLine {
  readonly indent: number;
  readonly content: string;
}

function parseAriaLines(lines: readonly string[]): ParsedAriaLine[] {
  const out: ParsedAriaLine[] = [];
  for (const raw of lines) {
    if (raw.trim().length === 0) continue;
    let indent = 0;
    while (indent < raw.length && raw.charCodeAt(indent) === 32) {
      indent += 1;
    }
    out.push({ indent, content: raw.slice(indent).trimEnd() });
  }
  return out;
}

function ariaLineContentMatches(actual: string, expected: string): boolean {
  if (actual === expected || actual === `${expected}:`) return true;
  if (!expected.includes("/")) return false;
  const regexToken = /\/([^/]+)\//g;
  if (!regexToken.test(expected)) return false;
  regexToken.lastIndex = 0;
  let pattern = "^";
  let cursor = 0;
  for (let match = regexToken.exec(expected); match !== null; match = regexToken.exec(expected)) {
    const literal = expected.slice(cursor, match.index);
    pattern += literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const inner = match[1] ?? "";
    pattern += `(?:"(?:${inner})"|(?:${inner}))`;
    cursor = match.index + match[0].length;
  }
  pattern += expected.slice(cursor).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  pattern += ":?$";
  try {
    return new RegExp(pattern).test(actual);
  } catch {
    return false;
  }
}

export function matchesAriaLines(snapshot: string, expectedLines: readonly string[]): boolean {
  const expected = parseAriaLines(expectedLines);
  if (expected.length === 0) return true;
  const actual = parseAriaLines(snapshot.split(/\r?\n/));
  if (actual.length < expected.length) return false;

  const firstExpected = expected[0];
  if (!firstExpected) return true;
  const baseExpectedIndent = firstExpected.indent;

  const expectedParentIndex: number[] = [];
  for (let k = 0; k < expected.length; k++) {
    const current = expected[k];
    let parent = -1;
    if (current) {
      for (let p = k - 1; p >= 0; p--) {
        const candidate = expected[p];
        if (candidate && candidate.indent < current.indent) {
          parent = p;
          break;
        }
      }
    }
    expectedParentIndex.push(parent);
  }

  const matchedActualIndices = new Array<number>(expected.length).fill(-1);

  const search = (expIdx: number, actStart: number, baseActualIndent: number): boolean => {
    if (expIdx >= expected.length) return true;
    const expLine = expected[expIdx];
    if (!expLine) return true;

    const targetIndent = baseActualIndent + (expLine.indent - baseExpectedIndent);
    if (targetIndent < 0) return false;

    const parentExpIdx = expectedParentIndex[expIdx] ?? -1;
    const parentActIdx = parentExpIdx >= 0 ? (matchedActualIndices[parentExpIdx] ?? -1) : -1;
    const parentActIndent = parentActIdx >= 0 ? (actual[parentActIdx]?.indent ?? -1) : -1;

    for (let j = actStart; j < actual.length; j++) {
      const actLine = actual[j];
      if (!actLine) continue;
      if (parentActIdx >= 0 && actLine.indent <= parentActIndent) {
        return false;
      }
      if (actLine.indent !== targetIndent) continue;
      if (!ariaLineContentMatches(actLine.content, expLine.content)) continue;
      matchedActualIndices[expIdx] = j;
      if (search(expIdx + 1, j + 1, baseActualIndent)) return true;
    }
    return false;
  };

  for (let i = 0; i < actual.length; i++) {
    const actLine = actual[i];
    if (!actLine) continue;
    if (!ariaLineContentMatches(actLine.content, firstExpected.content)) continue;
    matchedActualIndices[0] = i;
    if (search(1, i + 1, actLine.indent)) return true;
  }
  return false;
}

export function mimeTypeForPath(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

export function cacheControlForPath(pathname: string): string {
  if (pathname === "/release-assets.json") return "no-store";
  if (NO_CACHE_PATHS.has(pathname) || pathname.endsWith(".html") || pathname.endsWith(".webmanifest")) {
    return "no-cache";
  }
  if (pathname.startsWith("/assets/") || HASHED_ASSET_RE.test(pathname)) {
    return "public, max-age=31536000, immutable";
  }
  return "no-cache";
}

function isStaticAssetPathname(pathname: string): boolean {
  return (
    pathname.startsWith("/assets/") ||
    pathname.startsWith("/near/") ||
    pathname.startsWith("/market/") ||
    NO_CACHE_PATHS.has(pathname) ||
    STATIC_ASSET_EXT_RE.test(pathname)
  );
}

function headerString(
  headers: Readonly<Record<string, string | readonly string[] | undefined>> | undefined,
  lowerName: string,
): string | undefined {
  if (!headers) return undefined;
  for (const [key, val] of Object.entries(headers)) {
    if (key.toLowerCase() !== lowerName) continue;
    if (typeof val === "string") return val;
    if (Array.isArray(val)) return val.join(", ");
  }
  return undefined;
}

function acceptsHtmlNavigation(headers: Readonly<Record<string, string | readonly string[] | undefined>> | undefined): boolean {
  const accept = headerString(headers, "accept");
  if (accept === undefined || accept.trim().length === 0) return true;
  const lower = accept.toLowerCase();
  return lower.includes("text/html") || lower.includes("application/xhtml+xml") || lower.includes("*/*");
}

async function proxyUpstreamRequest(
  req: PwaRequestInput,
  targetBase: string,
  pathnameAndSearch: string,
  fetchImpl: typeof fetch,
): Promise<PwaResponseOutput> {
  const method = (req.method ?? "GET").toUpperCase();
  const targetUrl = `${targetBase.replace(/\/+$/, "")}${pathnameAndSearch}`;
  const forwardHeaders: Record<string, string> = {};
  if (req.headers) {
    for (const [key, val] of Object.entries(req.headers)) {
      const lower = key.toLowerCase();
      if (lower === "host" || lower === "connection" || lower === "content-length" || lower === "transfer-encoding") {
        continue;
      }
      if (typeof val === "string") forwardHeaders[key] = val;
      else if (Array.isArray(val)) forwardHeaders[key] = val.join(", ");
    }
  }

  const hasBody = method !== "GET" && method !== "HEAD" && req.body !== undefined && req.body.byteLength > 0;
  try {
    const upstream = await fetchImpl(targetUrl, {
      method,
      headers: forwardHeaders,
      ...(hasBody && req.body ? { body: Buffer.from(req.body) } : {}),
    });
    const outHeaders: Record<string, string> = {};
    upstream.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (lower === "connection" || lower === "transfer-encoding" || lower === "content-encoding" || lower === "content-length") {
        return;
      }
      outHeaders[lower] = value;
    });
    const bytes = Buffer.from(await upstream.arrayBuffer());
    return {
      status: upstream.status,
      headers: outHeaders,
      body: method === "HEAD" ? Buffer.alloc(0) : bytes,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      status: 502,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      },
      body: Buffer.from(`Bad Gateway: ${detail}\n`, "utf8"),
    };
  }
}

export async function handlePwaRequest(req: PwaRequestInput, options: PwaStaticServerOptions): Promise<PwaResponseOutput> {
  if (options.isOffline()) {
    return {
      status: 503,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      },
      body: Buffer.from("Service Unavailable (offline)\n", "utf8"),
    };
  }

  const method = (req.method ?? "GET").toUpperCase();
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
  } catch {
    return {
      status: 400,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
      body: Buffer.from("Bad Request\n", "utf8"),
    };
  }

  const pathname = parsedUrl.pathname;
  const pathnameAndSearch = `${parsedUrl.pathname}${parsedUrl.search}`;
  const fetchImpl = options.proxyFetch ?? fetch;

  if (pathname === "/.well-known" || pathname.startsWith("/.well-known/")) {
    return proxyUpstreamRequest(req, options.hostOrigin, pathnameAndSearch, fetchImpl);
  }

  if (pathname === "/directory" || pathname.startsWith("/directory/")) {
    const dirTarget = options.dirOrigin ?? options.hostOrigin;
    const stripped = pathname.slice("/directory".length) || "/";
    const targetPath = options.dirOrigin ? `${stripped}${parsedUrl.search}` : pathnameAndSearch;
    return proxyUpstreamRequest(req, dirTarget, targetPath, fetchImpl);
  }

  if (method !== "GET" && method !== "HEAD") {
    return {
      status: 405,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
      body: Buffer.from("Method Not Allowed\n", "utf8"),
    };
  }

  let decodedPathname: string;
  try {
    decodedPathname = decodeURIComponent(pathname);
  } catch {
    return {
      status: 400,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
      body: Buffer.from("Bad Request\n", "utf8"),
    };
  }

  if (decodedPathname.includes("\0")) {
    return {
      status: 400,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
      body: Buffer.from("Bad Request\n", "utf8"),
    };
  }

  const resolvedDist = resolve(options.distDir);
  const relTarget = decodedPathname === "/" ? "index.html" : decodedPathname.replace(/^\/+/, "");
  const candidatePath = resolve(resolvedDist, relTarget);

  if (candidatePath !== resolvedDist && !candidatePath.startsWith(`${resolvedDist}${sep}`)) {
    return {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
      body: Buffer.from("Not Found\n", "utf8"),
    };
  }

  if (statSync(candidatePath, { throwIfNoEntry: false })?.isFile()) {
    const bytes = method === "HEAD" ? Buffer.alloc(0) : readFileSync(candidatePath);
    return {
      status: 200,
      headers: {
        "content-type": mimeTypeForPath(candidatePath),
        "cache-control": cacheControlForPath(decodedPathname === "/" ? "/" : decodedPathname),
      },
      body: bytes,
    };
  }

  if (decodedPathname === "/market/index.json") {
    return {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-cache",
      },
      body: method === "HEAD" ? Buffer.alloc(0) : Buffer.from("{}\n", "utf8"),
    };
  }

  if (!isStaticAssetPathname(decodedPathname) && acceptsHtmlNavigation(req.headers)) {
    const indexPath = join(resolvedDist, "index.html");
    if (statSync(indexPath, { throwIfNoEntry: false })?.isFile()) {
      const bytes = method === "HEAD" ? Buffer.alloc(0) : readFileSync(indexPath);
      return {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-cache",
        },
        body: bytes,
      };
    }
  }

  return {
    status: 404,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
    body: method === "HEAD" ? Buffer.alloc(0) : Buffer.from("Not Found\n", "utf8"),
  };
}

function readIncomingBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer | string) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    });
    req.on("end", () => resolveBody(Buffer.concat(chunks)));
    req.on("error", rejectBody);
  });
}

export function createPwaStaticServer(options: PwaStaticServerOptions): PwaStaticServer {
  const sockets = new Set<Socket>();
  const server = createHttpServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const body = req.method === "GET" || req.method === "HEAD" ? undefined : await readIncomingBody(req);
      const out = await handlePwaRequest(
        {
          ...(req.method !== undefined ? { method: req.method } : {}),
          ...(req.url !== undefined ? { url: req.url } : {}),
          headers: req.headers,
          ...(body !== undefined ? { body } : {}),
        },
        options,
      );
      const responseHeaders: Record<string, string | number> = {
        ...out.headers,
        "content-length": out.body.byteLength,
      };
      if (options.isOffline()) {
        responseHeaders.connection = "close";
      }
      res.writeHead(out.status, responseHeaders);
      res.end(out.body);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      res.end(`Internal Server Error: ${detail}\n`);
    }
  });

  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  return {
    server,
    listen(port: number, host = "127.0.0.1"): Promise<number> {
      return new Promise((resolvePort, rejectPort) => {
        server.once("error", rejectPort);
        server.listen(port, host, () => {
          server.off("error", rejectPort);
          const addr = server.address();
          const bound = typeof addr === "object" && addr !== null ? addr.port : port;
          resolvePort(bound);
        });
      });
    },
    close(): Promise<void> {
      return new Promise((resolveClose) => {
        for (const socket of sockets) {
          socket.destroy();
        }
        sockets.clear();
        if (!server.listening) {
          resolveClose();
          return;
        }
        server.close(() => resolveClose());
      });
    },
  };
}

function tryBindPort(port: number, host: string): Promise<number | null> {
  return new Promise((resolvePort) => {
    const srv = createTcpServer();
    srv.unref();
    srv.once("error", () => resolvePort(null));
    srv.listen(port, host, () => {
      const addr = srv.address();
      const bound = typeof addr === "object" && addr !== null ? addr.port : null;
      srv.close(() => resolvePort(bound));
    });
  });
}

async function reserveLoopbackPort(taken: ReadonlySet<number>): Promise<number> {
  for (let attempt = 0; attempt < 30; attempt++) {
    const candidate = await tryBindPort(0, "127.0.0.1");
    if (candidate !== null && !taken.has(candidate)) return candidate;
  }
  throw new Error("Unable to reserve a free 127.0.0.1 TCP port");
}

async function reserveVerifyPorts(): Promise<VerifyStackPorts> {
  const taken = new Set<number>();
  const hostPort = await reserveLoopbackPort(taken);
  taken.add(hostPort);
  const dirPort = await reserveLoopbackPort(taken);
  taken.add(dirPort);
  const webPort = await reserveLoopbackPort(taken);
  return { hostPort, dirPort, webPort };
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function stopChildProcess(proc: ChildProcess | undefined): Promise<void> {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  await new Promise<void>((resolveDone) => {
    const timer = setTimeout(() => {
      if (proc.exitCode === null && proc.signalCode === null) {
        try {
          if (proc.pid !== undefined) process.kill(-proc.pid, "SIGKILL");
          else proc.kill("SIGKILL");
        } catch {
          proc.kill("SIGKILL");
        }
      }
    }, 3_000);
    timer.unref();
    proc.once("exit", () => {
      clearTimeout(timer);
      resolveDone();
    });
    proc.kill("SIGTERM");
  });
}

function runNodeScript(scriptPath: string, args: readonly string[], cwd: string): Promise<number> {
  return new Promise((resolveExit, rejectExit) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd,
      stdio: ["ignore", "inherit", "inherit"],
    });
    child.once("error", rejectExit);
    child.once("exit", (code, signal) => {
      resolveExit(code ?? (signal ? 130 : 1));
    });
  });
}

async function ensureMarketCatalogBuilt(rootDir: string): Promise<void> {
  const publicMarketIndex = join(rootDir, "apps/web/public/market/index.json");
  const builtMarketIndex = join(rootDir, "market/dist/index.json");
  if (existsSync(publicMarketIndex) || existsSync(builtMarketIndex)) return;
  const code = await runNodeScript(join(rootDir, "scripts/build-market.ts"), [], rootDir);
  if (code !== 0) {
    throw new Error(`scripts/build-market.ts exited with code ${code}`);
  }
}

async function waitForPolCity(hostOrigin: string, hostProc: ChildProcess, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (hostProc.exitCode !== null) {
      throw new Error(`pol dev host exited prematurely with code ${hostProc.exitCode}`);
    }
    try {
      const res = await fetch(`${hostOrigin}/.well-known/pol-city`);
      if (res.ok) {
        const parsed: unknown = await res.json();
        if (isRecord(parsed) && typeof parsed.did === "string" && parsed.did.length > 0) {
          return parsed.did;
        }
      }
    } catch {
      await sleepMs(150);
      continue;
    }
    await sleepMs(150);
  }
  throw new Error(`Timed out waiting for ${hostOrigin}/.well-known/pol-city`);
}

interface HeadlessChromeHandle {
  readonly pipe: CdpPipe;
  close(): Promise<void>;
}

function launchHeadlessChrome(chromePath: string): HeadlessChromeHandle {
  const userDataDir = mkdtempSync(join(tmpdir(), "pol-verify-chrome-"));
  const noSandbox = process.platform === "linux" && (process.env.CI === "true" || process.geteuid?.() === 0);
  const child = spawn(chromePath, buildChromeArgs(userDataDir, { noSandbox }), {
    stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
    detached: true,
  });

  let stderrTail = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    stderrTail = (stderrTail + chunk).slice(-2000);
  });

  const pipeOut = child.stdio[3];
  const pipeIn = child.stdio[4];
  if (!isWritableStream(pipeOut) || !isReadableStream(pipeIn)) {
    child.kill("SIGKILL");
    rmSync(userDataDir, { recursive: true, force: true });
    throw new Error("Chrome did not expose debugging pipes on fd 3 and fd 4");
  }

  const pipe = new CdpPipe(pipeOut, pipeIn);
  const exited = new Promise<void>((resolveExit) => child.once("exit", () => resolveExit()));
  child.once("error", (err) => {
    pipe.close(new Error(`Failed to launch Chrome: ${err.message}`));
  });
  child.once("exit", () => {
    const reason = stderrTail.trim().split("\n").pop() ?? "";
    pipe.close(new Error(`Chrome exited${reason ? `: ${reason}` : ""}`));
  });

  return {
    pipe,
    async close(): Promise<void> {
      await pipe.send("Browser.close").catch(() => undefined);
      await stopChildProcess(child);
      await Promise.race([exited, sleepMs(2_000)]);
      rmSync(userDataDir, { recursive: true, force: true });
    },
  };
}

interface PageErrorCollector {
  exceptions: string[];
  consoleErrors: string[];
  serverErrors: string[];
}

function formatRemoteObject(obj: unknown): string {
  if (!isRecord(obj)) return String(obj);
  if ("value" in obj && obj.value !== undefined) return String(obj.value);
  if (typeof obj.description === "string" && obj.description.length > 0) return obj.description;
  if (typeof obj.type === "string") return `[${obj.type}]`;
  return "unknown";
}

function extractExceptionSummary(params: Record<string, unknown> | undefined): string {
  if (!params || !isRecord(params.exceptionDetails)) return "Uncaught exception";
  const details = params.exceptionDetails;
  const text = typeof details.text === "string" ? details.text : "Exception";
  const exceptionDesc =
    isRecord(details.exception) && typeof details.exception.description === "string" ? details.exception.description : "";
  const url = typeof details.url === "string" && details.url.length > 0 ? ` (${details.url})` : "";
  return exceptionDesc ? `${text}: ${exceptionDesc}${url}` : `${text}${url}`;
}

async function evaluateInPage(pipe: CdpPipe, sessionId: string, expression: string): Promise<unknown> {
  const res = await pipe.send(
    "Runtime.evaluate",
    {
      expression,
      returnByValue: true,
      awaitPromise: true,
    },
    sessionId,
  );
  if (isRecord(res.exceptionDetails)) {
    throw new Error(`In-page evaluation failed: ${extractExceptionSummary(res)}`);
  }
  if (isRecord(res.result)) {
    return res.result.value;
  }
  return undefined;
}

const READ_BOOT_STATE_EXPR = `(() => {
  const root = document.documentElement;
  const ready = root ? root.getAttribute("data-pol-ready") === "1" : false;
  const boot = root ? (root.getAttribute("data-pol-boot") ?? "") : "";
  const appText = (document.getElementById("app")?.textContent ?? "").trim().slice(0, 240);
  const navId = String(performance.timeOrigin) + ":" + String(performance.getEntriesByType("navigation").length);
  return { ready, boot, appText, navId };
})()`;

const SETTLE_PAINT_EXPR = `new Promise((resolve) => {
  requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
})`;

const LAYOUT_AUDIT_EXPR = `(() => {
  const docEl = document.documentElement;
  const scrollWidth = docEl ? docEl.scrollWidth : 0;
  const horizontalOverflowPx = Math.max(0, Math.round((scrollWidth - window.innerWidth) * 100) / 100);

  const isVisible = (el) => {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.hasAttribute("hidden") || cur.getAttribute("aria-hidden") === "true") return false;
      if (cur.id === "landing" && (cur.classList.contains("gone") || cur.classList.contains("landing-finale"))) return false;
      const st = window.getComputedStyle(cur);
      if (st.display === "none" || st.visibility === "hidden" || st.visibility === "collapse" || Number(st.opacity) === 0) {
        return false;
      }
      cur = cur.parentElement;
    }
    return true;
  };

  const measureRect = (el) => {
    const st = window.getComputedStyle(el);
    if (st.display !== "contents") return el.getBoundingClientRect();
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const child of el.children) {
      const r = measureRect(child);
      if (r.width > 0 || r.height > 0) {
        if (r.left < minX) minX = r.left;
        if (r.top < minY) minY = r.top;
        if (r.right > maxX) maxX = r.right;
        if (r.bottom > maxY) maxY = r.bottom;
      }
    }
    if (!Number.isFinite(minX)) return { width: 0, height: 0 };
    return { width: maxX - minX, height: maxY - minY };
  };

  const brokenImages = [];
  for (const img of document.querySelectorAll("img")) {
    const src = (img.getAttribute("src") ?? "").trim();
    if (!src || !isVisible(img)) continue;
    if (img.complete && img.naturalWidth === 0) {
      brokenImages.push(src.slice(0, 120));
    }
  }

  const zeroSizeControls = [];
  for (const ctrl of document.querySelectorAll("button, a[href]")) {
    if (!isVisible(ctrl)) continue;
    const rect = measureRect(ctrl);
    if (rect.width === 0 || rect.height === 0) {
      const tag = ctrl.tagName.toLowerCase();
      const label = (ctrl.getAttribute("aria-label") || ctrl.textContent || ctrl.getAttribute("href") || tag)
        .replace(/\\s+/g, " ")
        .trim()
        .slice(0, 60);
      zeroSizeControls.push("<" + tag + '> "' + label + '"');
    }
  }

  const bodyText = document.body ? (document.body.innerText || "") : "";
  const hasObjectObjectText = bodyText.includes("[object Object]");

  return {
    horizontalOverflowPx,
    brokenImages,
    zeroSizeControls,
    hasObjectObjectText,
  };
})()`;

const WAIT_SW_STEP_EXPR = `(async () => {
  if (!("serviceWorker" in navigator) || !("caches" in window)) {
    return { supported: false, active: false, controlled: false, hasShell: false, assetCount: 0, allPrecached: false };
  }
  const reg = await navigator.serviceWorker.getRegistration("/");
  const active = Boolean(reg && reg.active && reg.active.state === "activated");
  const controlled = Boolean(navigator.serviceWorker.controller);
  const cache = await caches.open("pol-page-v2");
  const keys = await cache.keys();
  const cachedPaths = new Set(keys.map((req) => new URL(req.url).pathname));
  const hasShell = cachedPaths.has("/") || Boolean(await cache.match("/"));
  const assetCount = [...cachedPaths].filter((p) => p !== "/").length;

  const boot = JSON.parse(document.getElementById("boot-assets")?.textContent ?? "{}");
  const expected = Object.keys(boot.files ?? {});
  const allPrecached = expected.length > 0 && expected.every((p) => cachedPaths.has(p));

  return {
    supported: true,
    active,
    controlled,
    hasShell,
    assetCount,
    cached: keys.map((req) => req.url),
    allPrecached: allPrecached && assetCount >= 3,
  };
})()`;

function parseLayoutAuditReport(raw: unknown): LayoutAuditReport {
  if (!isRecord(raw)) {
    throw new Error("Malformed layout audit result from browser");
  }
  const horizontalOverflowPx = typeof raw.horizontalOverflowPx === "number" ? raw.horizontalOverflowPx : 0;
  const brokenImages = Array.isArray(raw.brokenImages) ? raw.brokenImages.filter((item): item is string => typeof item === "string") : [];
  const zeroSizeControls = Array.isArray(raw.zeroSizeControls)
    ? raw.zeroSizeControls.filter((item): item is string => typeof item === "string")
    : [];
  const hasObjectObjectText = raw.hasObjectObjectText === true;
  return { horizontalOverflowPx, brokenImages, zeroSizeControls, hasObjectObjectText };
}

function parseCdpAxNodes(raw: Record<string, unknown>): CdpAxNode[] {
  if (!Array.isArray(raw.nodes)) return [];
  const out: CdpAxNode[] = [];
  for (const entry of raw.nodes) {
    if (!isRecord(entry) || typeof entry.nodeId !== "string") continue;
    const toAxValue = (val: unknown): CdpAxValue | undefined => {
      if (!isRecord(val)) return undefined;
      return {
        ...(typeof val.type === "string" ? { type: val.type } : {}),
        ...("value" in val ? { value: val.value } : {}),
      };
    };
    const toAxProps = (arr: unknown): CdpAxProperty[] | undefined => {
      if (!Array.isArray(arr)) return undefined;
      const props: CdpAxProperty[] = [];
      for (const p of arr) {
        if (!isRecord(p) || typeof p.name !== "string") continue;
        const val = toAxValue(p.value);
        props.push({ name: p.name, ...(val !== undefined ? { value: val } : {}) });
      }
      return props;
    };
    const role = toAxValue(entry.role);
    const chromeRole = toAxValue(entry.chromeRole);
    const name = toAxValue(entry.name);
    const value = toAxValue(entry.value);
    const properties = toAxProps(entry.properties);
    const ignoredReasons = toAxProps(entry.ignoredReasons);
    const childIds = Array.isArray(entry.childIds) ? entry.childIds.filter((id): id is string => typeof id === "string") : undefined;
    out.push({
      nodeId: entry.nodeId,
      ...(typeof entry.ignored === "boolean" ? { ignored: entry.ignored } : {}),
      ...(ignoredReasons !== undefined ? { ignoredReasons } : {}),
      ...(role !== undefined ? { role } : {}),
      ...(chromeRole !== undefined ? { chromeRole } : {}),
      ...(name !== undefined ? { name } : {}),
      ...(value !== undefined ? { value } : {}),
      ...(childIds !== undefined ? { childIds } : {}),
      ...(typeof entry.parentId === "string" ? { parentId: entry.parentId } : {}),
      ...(properties !== undefined ? { properties } : {}),
    });
  }
  return out;
}

async function waitForPolReady(
  pipe: CdpPipe,
  sessionId: string,
  timeoutMs: number,
  label: string,
  previousNavId?: string,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let lastBoot = "";
  let lastAppText = "";
  while (Date.now() < deadline) {
    try {
      const raw = await evaluateInPage(pipe, sessionId, READ_BOOT_STATE_EXPR);
      if (isRecord(raw)) {
        const navId = typeof raw.navId === "string" ? raw.navId : "";
        const boot = typeof raw.boot === "string" ? raw.boot : "";
        const appText = typeof raw.appText === "string" ? raw.appText : "";
        lastBoot = boot;
        lastAppText = appText;
        if (previousNavId !== undefined && navId === previousNavId) {
          await sleepMs(80);
          continue;
        }
        if (boot === "failed") {
          throw new Error(`[${label}] pol boot failed: ${appText || "data-pol-boot=failed"}`);
        }
        if (raw.ready === true) {
          return navId;
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes("pol boot failed")) {
        throw err;
      }
    }
    await sleepMs(100);
  }
  throw new Error(`[${label}] Timed out after ${timeoutMs}ms waiting for data-pol-ready="1" (boot="${lastBoot}", app="${lastAppText}")`);
}

export function missingFirstVisitFiles(origin: string, used: Iterable<string>, cached: readonly string[]): string[] {
  const stored = new Set(cached);
  return [...used].filter((url) => {
    if (stored.has(url)) return false;
    const asset = new URL(url);
    return (
      asset.origin === origin &&
      asset.pathname.startsWith("/assets/") &&
      (HASHED_ASSET_RE.test(asset.pathname) || asset.pathname.startsWith("/assets/plugins/"))
    );
  });
}

async function waitForServiceWorkerPrecache(
  pipe: CdpPipe,
  sessionId: string,
  timeoutMs: number,
  origin: string,
  used: ReadonlySet<string>,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastStatus = "pending";
  while (Date.now() < deadline) {
    const raw = await evaluateInPage(pipe, sessionId, WAIT_SW_STEP_EXPR);
    if (isRecord(raw)) {
      if (raw.supported === false) {
        throw new Error("Service Worker or CacheStorage unavailable (ensure Secure Context on 127.0.0.1)");
      }
      const active = raw.active === true;
      const controlled = raw.controlled === true;
      const hasShell = raw.hasShell === true;
      const assetCount = typeof raw.assetCount === "number" ? raw.assetCount : 0;
      const allPrecached = raw.allPrecached === true;
      lastStatus = `active=${String(active)} controlled=${String(controlled)} hasShell=${String(hasShell)} assets=${assetCount} allPrecached=${String(allPrecached)}`;
      if (active && controlled && hasShell && assetCount >= 3 && allPrecached) {
        const missing = missingFirstVisitFiles(origin, used, Array.isArray(raw.cached) ? raw.cached : []);
        if (!missing.length) return;
        lastStatus += ` first visit missing: ${missing.join(", ")}`;
      }
    }
    await sleepMs(200);
  }
  throw new Error(`Timed out waiting for Service Worker precache (${lastStatus})`);
}

function assertCleanAudit(label: string, layout: LayoutAuditReport, ariaSnapshot: string, errors: PageErrorCollector): void {
  const problems: string[] = [];
  if (errors.exceptions.length > 0) {
    problems.push(`uncaught exceptions: ${errors.exceptions.join(" | ")}`);
  }
  if (errors.consoleErrors.length > 0) {
    problems.push(`console.error: ${errors.consoleErrors.join(" | ")}`);
  }
  if (errors.serverErrors.length > 0) {
    problems.push(`HTTP >= 500: ${errors.serverErrors.join(" | ")}`);
  }
  if (layout.horizontalOverflowPx > 1) {
    problems.push(`horizontal overflow ${layout.horizontalOverflowPx}px > 1px`);
  }
  if (layout.brokenImages.length > 0) {
    problems.push(`broken visible <img>: ${layout.brokenImages.join(", ")}`);
  }
  if (layout.zeroSizeControls.length > 0) {
    problems.push(`zero-size visible controls: ${layout.zeroSizeControls.join(", ")}`);
  }
  if (layout.hasObjectObjectText) {
    problems.push('visible "[object Object]" text in document.body');
  }
  if (ariaSnapshot.trim().length === 0 || !SEMANTIC_LANDMARK_OR_CONTROL_RE.test(ariaSnapshot)) {
    problems.push("ARIA snapshot lacks semantic landmarks or interactive controls");
  }

  if (problems.length > 0) {
    throw new Error(`[${label}] Browser audit failed:\n  - ${problems.join("\n  - ")}`);
  }
}

async function capturePngScreenshot(pipe: CdpPipe, sessionId: string, outPath: string): Promise<string> {
  mkdirSync(dirname(outPath), { recursive: true });
  const shot = await pipe.send("Page.captureScreenshot", { format: "png", fromSurface: true }, sessionId);
  if (typeof shot.data !== "string" || shot.data.length === 0) {
    throw new Error("CDP Page.captureScreenshot returned empty image data");
  }
  writeFileSync(outPath, Buffer.from(shot.data, "base64"));
  return outPath;
}

async function applyViewportAndTheme(pipe: CdpPipe, sessionId: string, profile: ViewportProfile): Promise<void> {
  await pipe.send(
    "Emulation.setDeviceMetricsOverride",
    {
      width: profile.width,
      height: profile.height,
      deviceScaleFactor: 1,
      mobile: profile.mobile,
    },
    sessionId,
  );
  await pipe.send(
    "Emulation.setEmulatedMedia",
    {
      features: [{ name: "prefers-color-scheme", value: profile.colorScheme }],
    },
    sessionId,
  );
}

async function collectViewportAudit(
  pipe: CdpPipe,
  sessionId: string,
  profile: ViewportProfile,
  auditLabel: string,
  errors: PageErrorCollector,
  screenshotFile: string | undefined,
): Promise<ViewportAuditResult> {
  await evaluateInPage(pipe, sessionId, SETTLE_PAINT_EXPR);
  await sleepMs(150);

  const rawLayout = await evaluateInPage(pipe, sessionId, LAYOUT_AUDIT_EXPR);
  const layout = parseLayoutAuditReport(rawLayout);

  const axTree = await pipe.send("Accessibility.getFullAXTree", {}, sessionId);
  const ariaSnapshot = formatAriaSnapshot(parseCdpAxNodes(axTree));

  let screenshotPath: string | undefined;
  if (screenshotFile !== undefined) {
    screenshotPath = await capturePngScreenshot(pipe, sessionId, screenshotFile);
  }

  assertCleanAudit(auditLabel, layout, ariaSnapshot, errors);
  return { profile, layout, ariaSnapshot, screenshotPath };
}

async function auditTargetInChrome(
  chromePath: string,
  targetUrl: string,
  options: VerifyBrowserOptions,
  setUpstreamOffline: (offline: boolean) => void,
): Promise<{ readonly audits: readonly ViewportAuditResult[]; readonly offlineAudit: ViewportAuditResult | undefined }> {
  const chrome = launchHeadlessChrome(chromePath);
  try {
    const targetOrigin = new URL(targetUrl).origin;
    const created = await chrome.pipe.send("Target.createTarget", { url: "about:blank" });
    if (typeof created.targetId !== "string") {
      throw new Error("CDP Target.createTarget did not return a targetId");
    }
    const attached = await chrome.pipe.send("Target.attachToTarget", { targetId: created.targetId, flatten: true });
    if (typeof attached.sessionId !== "string") {
      throw new Error("CDP Target.attachToTarget did not return a sessionId");
    }
    const sessionId = attached.sessionId;

    const errors: PageErrorCollector = {
      exceptions: [],
      consoleErrors: [],
      serverErrors: [],
    };
    const clearErrors = (): void => {
      errors.exceptions = [];
      errors.consoleErrors = [];
      errors.serverErrors = [];
    };

    let networkPhase: "online" | "offline" = "online";
    let mainFrameId = "";
    let lastMainDocStatus = 0;
    let navigations = 0;
    const firstVisit = new Set<string>();
    const verifyFirstVisit = options.mode === "pwa" && options.offlineReload;

    chrome.pipe.on((msg) => {
      if (msg.sessionId !== sessionId) return;
      if (msg.method === "Page.javascriptDialogOpening") {
        void chrome.pipe.send("Page.handleJavaScriptDialog", { accept: false }, sessionId).catch(() => undefined);
        return;
      }
      if (msg.method === "Runtime.exceptionThrown") {
        errors.exceptions.push(extractExceptionSummary(msg.params));
        return;
      }
      if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
        const args = Array.isArray(msg.params.args) ? msg.params.args.map(formatRemoteObject).join(" ") : "console.error";
        errors.consoleErrors.push(args);
        return;
      }
      if (msg.method === "Network.responseReceived" && isRecord(msg.params) && isRecord(msg.params.response)) {
        const res = msg.params.response;
        const url = typeof res.url === "string" ? res.url : "";
        const status = typeof res.status === "number" ? res.status : 0;
        if (verifyFirstVisit && networkPhase === "online" && status === 200 && url.startsWith("http")) firstVisit.add(url);
        const resType = typeof msg.params.type === "string" ? msg.params.type : "";
        const frameId = typeof msg.params.frameId === "string" ? msg.params.frameId : "";
        if (resType === "Document" && (mainFrameId === "" || frameId === mainFrameId)) {
          navigations++;
          lastMainDocStatus = status;
        }
        if (status >= 500 && url.startsWith(targetOrigin)) {
          if (networkPhase === "online" || resType === "Document") {
            errors.serverErrors.push(`${status} ${url}`);
          }
        }
      }
    });

    await chrome.pipe.send("Page.enable", {}, sessionId);
    await chrome.pipe.send("Runtime.enable", {}, sessionId);
    await chrome.pipe.send("Network.enable", {}, sessionId);
    await chrome.pipe.send("Accessibility.enable", {}, sessionId);

    const frameTree = await chrome.pipe.send("Page.getFrameTree", {}, sessionId);
    if (isRecord(frameTree.frameTree) && isRecord(frameTree.frameTree.frame) && typeof frameTree.frameTree.frame.id === "string") {
      mainFrameId = frameTree.frameTree.frame.id;
    }

    const audits: ViewportAuditResult[] = [];
    let currentNavId = "";

    for (let idx = 0; idx < VIEWPORT_PROFILES.length; idx++) {
      const profile = VIEWPORT_PROFILES[idx];
      if (!profile) continue;
      await applyViewportAndTheme(chrome.pipe, sessionId, profile);

      if (idx === 0) {
        clearErrors();
        const nav = await chrome.pipe.send("Page.navigate", { url: targetUrl }, sessionId);
        if (typeof nav.errorText === "string" && nav.errorText.length > 0) {
          throw new Error(`Navigation to ${targetUrl} failed: ${nav.errorText}`);
        }
        currentNavId = await waitForPolReady(chrome.pipe, sessionId, options.timeoutMs, profile.label);
      } else {
        clearErrors();
        await waitForPolReady(chrome.pipe, sessionId, options.timeoutMs, profile.label);
      }

      const shotFile = options.screenshotDir ? join(resolve(options.screenshotDir), `${profile.id}.png`) : undefined;
      const result = await collectViewportAudit(chrome.pipe, sessionId, profile, profile.label, errors, shotFile);
      audits.push(result);
    }

    const primaryAudit = audits[0];
    if (primaryAudit && options.ariaOut) {
      const outFile = resolve(options.ariaOut);
      mkdirSync(dirname(outFile), { recursive: true });
      writeFileSync(outFile, `${primaryAudit.ariaSnapshot}\n`, "utf8");
    }
    if (primaryAudit && options.ariaExpect) {
      const expectFile = resolve(options.ariaExpect);
      const expectedText = readFileSync(expectFile, "utf8");
      if (!matchesAriaLines(primaryAudit.ariaSnapshot, expectedText.split(/\r?\n/))) {
        throw new Error(
          `ARIA snapshot did not match ${options.ariaExpect}\nExpected:\n${expectedText.trim()}\n\nActual:\n${primaryAudit.ariaSnapshot}`,
        );
      }
    }

    let offlineAudit: ViewportAuditResult | undefined;
    if (options.offlineReload) {
      const desktopLight = VIEWPORT_PROFILES[0];
      if (!desktopLight) throw new Error("Missing default viewport profile");
      await applyViewportAndTheme(chrome.pipe, sessionId, desktopLight);
      await waitForServiceWorkerPrecache(chrome.pipe, sessionId, options.timeoutMs, targetOrigin, firstVisit);
      if (verifyFirstVisit && navigations !== 1) throw new Error(`Expected one online visit before going offline, saw ${navigations}`);
      const setOffline = async (offline: boolean) => {
        networkPhase = offline ? "offline" : "online";
        setUpstreamOffline(offline);
        if (offline && verifyFirstVisit) await chrome.pipe.send("Network.clearBrowserCache", {}, sessionId);
        await chrome.pipe.send(
          "Network.emulateNetworkConditions",
          { offline, latency: 0, downloadThroughput: offline ? 0 : -1, uploadThroughput: offline ? 0 : -1 },
          sessionId,
        );
      };

      clearErrors();
      lastMainDocStatus = 0;
      await setOffline(true);

      const loadFired = chrome.pipe.once((m) => m.sessionId === sessionId && m.method === "Page.loadEventFired", options.timeoutMs);
      loadFired.catch(() => undefined);

      await chrome.pipe.send("Page.reload", { ignoreCache: false }, sessionId);
      await loadFired;
      await waitForPolReady(chrome.pipe, sessionId, options.timeoutMs, "Offline hard-reload", currentNavId);

      if (lastMainDocStatus >= 400) {
        throw new Error(`[Offline hard-reload] Document reload failed with HTTP ${lastMainDocStatus}`);
      }

      const offlineShot = options.screenshotDir ? join(resolve(options.screenshotDir), "offline-reload.png") : undefined;
      offlineAudit = await collectViewportAudit(chrome.pipe, sessionId, desktopLight, "Offline hard-reload", errors, offlineShot);
      if (verifyFirstVisit && !options.url) {
        await setOffline(false);
        const pinned = await evaluateInPage(
          chrome.pipe,
          sessionId,
          `(async()=>{
          const { modules,rev }=await fetch("/release-assets.json",{cache:"no-store"}).then(r=>r.json());
          const ids=["@pol-market/events","@pol-view/events"];
          const channel=new MessageChannel();
          const reply=new Promise((resolve,reject)=>{channel.port1.onmessage=({data})=>data.ok?resolve():reject(new Error(data.error))});
          navigator.serviceWorker.controller.postMessage({type:"pol:install",release:rev,ids},[channel.port2]);
          await reply;
          return [...new Set(ids.flatMap(id=>modules[id]))];
        })()`,
        );
        await setOffline(true);
        const count = await evaluateInPage(
          chrome.pipe,
          sessionId,
          `(async () => {
          const files=${JSON.stringify(pinned)};
          for (const path of files) {
            const response=await fetch(path);
            if(!response.ok||!(await response.arrayBuffer()).byteLength)throw new Error("Offline file missing "+path);
          }
          return files.length;
        })()`,
        );
        if (!count) throw new Error("Offline market entries missing");
        console.log(`PASS  Offline Events installation (${count} files)`);
      }
    }

    return { audits, offlineAudit };
  } finally {
    await chrome.close();
  }
}

export async function runVerifyBrowser(
  options: VerifyBrowserOptions,
  rootDir = resolve(import.meta.dirname, ".."),
): Promise<VerifyBrowserResult> {
  const chromePath = findChromeBinary(options.chrome);

  if (options.url) {
    const { audits, offlineAudit } = await auditTargetInChrome(chromePath, options.url, options, () => undefined);
    return {
      mode: options.mode,
      origin: options.url,
      audits,
      offlineAudit,
    };
  }

  await ensureMarketCatalogBuilt(rootDir);
  const ports = await reserveVerifyPorts();
  const tempDir = mkdtempSync(join(tmpdir(), "pol-verify-browser-"));
  const dataDir = join(tempDir, "data");
  const distDir = join(tempDir, "dist");
  mkdirSync(dataDir, { recursive: true });

  const patchPath = join(tempDir, "patch.json");
  writeFileSync(patchPath, `${JSON.stringify(buildVerifyDevPatchLayer(dataDir, ports), null, 2)}\n`, "utf8");

  const hostOrigin = `http://127.0.0.1:${ports.hostPort}`;
  const dirOrigin = `http://127.0.0.1:${ports.dirPort}`;
  const webOrigin = `http://127.0.0.1:${ports.webPort}`;

  let upstreamOffline = false;
  let hostProc: ChildProcess | undefined;
  let viteServer: ViteDevServer | undefined;
  let pwaServer: PwaStaticServer | undefined;

  try {
    hostProc = spawn(process.execPath, [join(rootDir, "apps/cli/src/main.ts"), "--profile", "dev", "--patch", patchPath], {
      cwd: rootDir,
      stdio: ["ignore", "ignore", "inherit"],
    });
    const cityDid = await waitForPolCity(hostOrigin, hostProc, options.timeoutMs);

    if (options.mode === "dev") {
      viteServer = await createViteServer({
        configFile: join(rootDir, "apps/web/vite.config.ts"),
        root: join(rootDir, "apps/web"),
        logLevel: "error",
        define: {
          "import.meta.env.VITE_DIRECTORY": JSON.stringify(dirOrigin),
          "import.meta.env.VITE_CITY": JSON.stringify(cityDid),
        },
        server: {
          host: "127.0.0.1",
          port: ports.webPort,
          strictPort: true,
          proxy: {
            "/.well-known": { target: hostOrigin, changeOrigin: false },
          },
        },
      });
      await viteServer.listen();
    } else {
      await viteBuild({
        configFile: join(rootDir, "apps/web/vite.config.ts"),
        root: join(rootDir, "apps/web"),
        logLevel: "error",
        define: {
          "import.meta.env.VITE_DIRECTORY": JSON.stringify(dirOrigin),
          "import.meta.env.VITE_CITY": JSON.stringify(cityDid),
        },
        build: {
          outDir: distDir,
          emptyOutDir: true,
        },
      });
      pwaServer = createPwaStaticServer({
        distDir,
        hostOrigin,
        dirOrigin,
        isOffline: () => upstreamOffline,
      });
      await pwaServer.listen(ports.webPort, "127.0.0.1");
    }

    const { audits, offlineAudit } = await auditTargetInChrome(chromePath, webOrigin, options, (offline) => {
      upstreamOffline = offline;
    });

    return {
      mode: options.mode,
      origin: webOrigin,
      audits,
      offlineAudit,
    };
  } finally {
    if (pwaServer) await pwaServer.close();
    if (viteServer) await viteServer.close();
    await stopChildProcess(hostProc);
    rmSync(tempDir, { recursive: true, force: true });
  }
}

async function main(): Promise<number> {
  const options = parseVerifyBrowserArgs(process.argv.slice(2));
  const result = await runVerifyBrowser(options);
  for (const audit of result.audits) {
    const lines = audit.ariaSnapshot.split("\n").length;
    console.log(`PASS  ${audit.profile.label} (overflow=${audit.layout.horizontalOverflowPx}px, ariaLines=${lines})`);
  }
  if (result.offlineAudit) {
    const lines = result.offlineAudit.ariaSnapshot.split("\n").length;
    console.log(`PASS  Offline hard-reload (overflow=${result.offlineAudit.layout.horizontalOverflowPx}px, ariaLines=${lines})`);
  }
  return 0;
}

if (import.meta.main) {
  try {
    const exitCode = await main();
    process.exit(exitCode);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
