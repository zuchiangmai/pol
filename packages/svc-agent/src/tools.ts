import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { type Live, readLive } from "@pol/boot/config";
import type { AgentDeliverableKind, AgentRoleId } from "@pol/contract/svc/agent";
import type { Storage } from "@pol/host";
import {
  asArray,
  asObject,
  type CityServiceHub,
  type PublicWebPage,
  type PublicWebSearchResponse,
  type ReadPublicWebPageOptions,
  readPublicWebPage,
  type SearchPublicWebOptions,
  SvcFailure,
  searchPublicWeb,
  type Who,
} from "@pol/svc-kit";
import { Cid, DRISL, decode, RAW, resolvePath, toHex } from "@pol/zu";
import { buildArchivePublishRecord, buildNoticePublishRecord, type CityRecordSigner, verifyLivePassCall } from "./city-pass.ts";
import { CodemodeScratchpad, DEFAULT_CODEMODE_MAX_OUTPUT_BYTES, MAX_CODEMODE_TIMEOUT_MS, runCodemode } from "./codemode.ts";
import {
  HostAttachmentStore,
  type HostModelCallInput,
  type HostModelCallOutput,
  inspectDeckFile,
  synthesizeDeckArticle,
  type TranscribeAudioFn,
  transcribeHostAudio,
} from "./deck-audio.ts";
import { QUERYABLE_PLUGINS, queryCityPlugin } from "./plugin-bridge.ts";
import type { SandboxBackend, SandboxLanguage } from "./sandbox.ts";
import type { AgentStore, DeliverableBlobItem, DeliverableItem, PlanStepItem, PlanStepStatus } from "./store.ts";
import {
  assertCanFlowTo,
  canFlowTo,
  classifyRecordScope,
  DRAFT_TAINT_WARNING,
  type FlowDecision,
  intersectReaderScopes,
  observeRecord,
  PUBLIC_SCOPE,
  type ReaderScope,
  SessionTaintTracker,
} from "./taint.ts";

export interface KeptBlobRef {
  readonly cid: string;
  readonly size: number;
}

export interface IllustrationRequest {
  readonly prompt: string;
  readonly aspect: string;
  readonly user: string;
}

export interface IllustrationPicture {
  readonly bytes: Uint8Array;
  readonly mime: string;
}

export interface HandoffToolRequest {
  readonly toBot: string;
  readonly toRole?: string;
  readonly summary: string;
  readonly ask: string;
  readonly includeWorkspace?: boolean;
}

export interface HandoffToolResult {
  readonly job: string;
  readonly state: string;
  readonly toBot: string;
}

export type ReadWebPageFn = (url: string, opts?: ReadPublicWebPageOptions) => Promise<PublicWebPage>;

export type SearchWebFn = (query: string, opts?: SearchPublicWebOptions) => Promise<PublicWebSearchResponse>;

export const MAX_WEB_CALLS_PER_RUN = 12;
const MAX_TRACKED_WEB_RUNS = 4_096;

export interface ToolRunContext {
  readonly city: string;
  readonly citySite?: string;
  readonly asker: string;
  readonly owner?: string;
  readonly holder?: string;
  readonly cap?: string;
  readonly bot?: string;
  readonly role?: AgentRoleId;
  readonly store?: AgentStore;
  readonly jobId: string;
  readonly runKey?: string;
  readonly signal: AbortSignal;
  readonly includeSandbox?: boolean;
  readonly allowedPlugins?: readonly string[];
  readonly allowedTools?: ReadonlySet<string>;
  readonly hub?: CityServiceHub;
  readonly readWebPage?: ReadWebPageFn;
  readonly searchWeb?: SearchWebFn;
  readonly is?: (asker: string | undefined, who: Who) => boolean;
  readonly getTaint?: () => ReaderScope;
  readonly onPlanUpdated?: (steps: readonly PlanStepItem[]) => Promise<void> | void;
  readonly onDeliverableAdded?: (deliverable: DeliverableItem) => Promise<void> | void;
  readonly onMemoryChanged?: () => Promise<void> | void;
  readonly onHandoff?: (req: HandoffToolRequest) => Promise<HandoffToolResult>;
  readonly keepBlob?: (bytes: Uint8Array, mime: string) => Promise<KeptBlobRef> | KeptBlobRef;
  readonly drawIllustration?: (req: IllustrationRequest) => Promise<IllustrationPicture>;
  readonly attachments?: HostAttachmentStore;
  readonly transcribeAudio?: TranscribeAudioFn;
  readonly callModel?: (req: HostModelCallInput) => Promise<HostModelCallOutput>;
  readonly now?: () => number;
}

export type ToolDestination =
  | "public"
  | ReadonlySet<string>
  | ((input: Record<string, unknown>, ctx: ToolRunContext) => "public" | ReadonlySet<string> | undefined);

export interface AgentTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly requiresSandbox?: boolean;
  readonly requiresBot?: boolean;
  readonly needsApproval?: boolean | ((input: Record<string, unknown>, ctx: ToolRunContext) => boolean);
  readonly destination?: ToolDestination;
  execute(input: Record<string, unknown>, ctx: ToolRunContext): Promise<unknown>;
}

export interface ProposedDraft {
  readonly type: string;
  readonly key: string;
  readonly summary: string;
  readonly body: unknown;
  readonly tainted: boolean;
  readonly requiresExplicitWideningApproval?: boolean;
  readonly taintSources?: readonly string[];
  readonly warning?: string;
}

export function checkToolDestinationFlow(
  tool: AgentTool,
  input: Record<string, unknown>,
  ctx: ToolRunContext,
  scope: ReaderScope,
): FlowDecision {
  if (tool.name === "propose_draft" || tool.destination === undefined) {
    return { ok: true };
  }
  const target = typeof tool.destination === "function" ? tool.destination(input, ctx) : tool.destination;
  if (target === undefined) return { ok: true };
  return canFlowTo(scope, target);
}

export function buildProposedDraft(input: Record<string, unknown>, ctx: Pick<ToolRunContext, "asker">, scope: ReaderScope): ProposedDraft {
  const type = typeof input.type === "string" ? input.type : "";
  const key = typeof input.key === "string" ? input.key : "";
  const summary = typeof input.summary === "string" ? input.summary : "";
  const body = input.body ?? {};
  const bodyObj = asObject(body);
  const classified = classifyRecordScope({
    ...(ctx.asker.trim() !== "" ? { by: ctx.asker.trim() } : {}),
    type,
    ...(bodyObj ? { body: bodyObj } : {}),
  });
  const targetAudience: "public" | ReadonlySet<string> =
    classified.readers !== "public" && classified.readers.size === 0 ? "public" : classified.readers;
  const flow = canFlowTo(scope, targetAudience);
  if (!flow.ok) {
    return {
      type,
      key,
      summary,
      body,
      tainted: true,
      requiresExplicitWideningApproval: true,
      taintSources: [...flow.sources],
      warning: DRAFT_TAINT_WARNING,
    };
  }
  return {
    type,
    key,
    summary,
    body,
    tainted: false,
  };
}

export interface ServiceCallSummary {
  readonly name: string;
  readonly doc?: string;
  readonly args?: unknown;
  readonly ret?: unknown;
  readonly errs?: Readonly<Record<string, string>>;
}

export interface ServiceSummary {
  readonly name: string;
  readonly doc?: string;
  readonly calls: readonly ServiceCallSummary[];
}

export interface OpenAiToolSpec {
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
}

export function toOpenAiTool(tool: AgentTool): OpenAiToolSpec {
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  };
}

export function isPrivateRecordType(type: string | undefined): boolean {
  return type === "me" || (type?.startsWith("me/") ?? false);
}

export function detectMediaMime(bytes: Uint8Array, pathHint?: string, explicitMime?: string): string {
  const at = (i: number, ...b: number[]) => bytes.byteLength >= i + b.length && b.every((x, j) => bytes[i + j] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  if (at(0, 0x47, 0x49, 0x46, 0x38, 0x37, 0x61) || at(0, 0x47, 0x49, 0x46, 0x38, 0x39, 0x61)) return "image/gif";
  if (at(0, 0x25, 0x50, 0x44, 0x46, 0x2d)) return "application/pdf";

  const headUtf8 = Buffer.from(bytes.subarray(0, Math.min(bytes.byteLength, 512)))
    .toString("utf8")
    .trimStart();
  if (headUtf8.startsWith("<svg") || (headUtf8.startsWith("<?xml") && headUtf8.includes("<svg"))) {
    return "image/svg+xml";
  }

  const cleanMime = explicitMime?.trim().toLowerCase();
  if (cleanMime && /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(cleanMime)) {
    return cleanMime;
  }

  const ext = posix.extname((pathHint ?? "").toLowerCase());
  switch (ext) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    case ".svg":
      return "image/svg+xml";
    case ".pdf":
      return "application/pdf";
    case ".md":
      return "text/markdown";
    case ".txt":
      return "text/plain";
    case ".json":
      return "application/json";
    case ".csv":
      return "text/csv";
    case ".html":
      return "text/html";
    default:
      return "application/octet-stream";
  }
}

export interface ResolvedWorkspacePath {
  readonly relPath: string;
  readonly absPath: string;
}

export function resolveWorkspacePath(rawPath: unknown, allowRoot = true): ResolvedWorkspacePath {
  if (rawPath !== undefined && typeof rawPath !== "string") {
    throw new Error("workspace path must be a string");
  }
  const raw = typeof rawPath === "string" ? rawPath.trim() : "";
  if (raw.includes("\u0000")) {
    throw new Error("workspace path must not contain null bytes");
  }
  const effective = raw === "" ? "." : raw;
  const absPath = effective.startsWith("/") ? posix.normalize(effective) : posix.resolve("/workspace", effective);
  if (absPath !== "/workspace" && !absPath.startsWith("/workspace/")) {
    throw new Error(`path "${raw}" escapes /workspace`);
  }
  const relPath = absPath === "/workspace" ? "." : absPath.slice("/workspace/".length);
  if (!allowRoot && relPath === ".") {
    throw new Error("a file path inside /workspace is required");
  }
  return { relPath, absPath };
}

function toJsonSafe(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_key, item: unknown) => {
      if (typeof item === "bigint") return Number(item);
      if (item instanceof Uint8Array) return `bytes(${item.byteLength})`;
      return item;
    }),
  );
}

function matchesQuery(value: unknown, query: string): boolean {
  if (!query) return true;
  const needle = query.toLowerCase();
  try {
    return JSON.stringify(toJsonSafe(value)).toLowerCase().includes(needle);
  } catch {
    return false;
  }
}

function encodeSearchCursor(by: string, type: string, key: string): string {
  return Buffer.from(JSON.stringify([by, type, key]), "utf8").toString("base64url");
}

function decodeSearchCursor(raw: string): readonly [string, string, string] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw new Error("invalid search_records cursor");
  }
  const arr = asArray(parsed);
  if (!arr || arr.length !== 3 || typeof arr[0] !== "string" || typeof arr[1] !== "string" || typeof arr[2] !== "string") {
    throw new Error("invalid search_records cursor");
  }
  return [arr[0], arr[1], arr[2]];
}

function tokenizeSearchText(text: string): string[] {
  const normalized = text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  const parts = normalized.split(/[^a-z0-9_]+/).filter((t) => t.length > 0);
  const out: string[] = [];
  for (const part of parts) {
    out.push(part);
    if (part.includes("_")) {
      for (const sub of part.split("_")) {
        if (sub.length > 0) out.push(sub);
      }
    }
  }
  return out;
}

function schemaText(schema: unknown): string {
  const obj = asObject(schema);
  if (!obj) return "";
  const chunks: string[] = [];
  if (typeof obj.description === "string") chunks.push(obj.description);
  if (typeof obj.doc === "string") chunks.push(obj.doc);
  const props = asObject(obj.properties) ?? asObject(obj.fields);
  if (props) {
    for (const [key, val] of Object.entries(props)) {
      chunks.push(key);
      chunks.push(schemaText(val));
    }
  }
  return chunks.join(" ");
}

interface SearchableCapability {
  readonly kind: "tool" | "service";
  readonly name: string;
  readonly service?: string;
  readonly call?: string;
  readonly description: string;
  readonly parameters: unknown;
  readonly tokens: readonly string[];
}

function rankCapabilities(items: readonly SearchableCapability[], rawQuery: string, limit: number): Array<Record<string, unknown>> {
  const queryTokens = tokenizeSearchText(rawQuery);
  if (queryTokens.length === 0) {
    return [...items]
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, limit)
      .map((item) => ({
        kind: item.kind,
        name: item.name,
        ...(item.service ? { service: item.service } : {}),
        ...(item.call ? { call: item.call } : {}),
        description: item.description,
        parameters: item.parameters,
        score: 1,
      }));
  }

  const docCount = Math.max(1, items.length);
  const avgDocLen = items.reduce((sum, d) => sum + Math.max(1, d.tokens.length), 0) / docCount;
  const docFreq = new Map<string, number>();
  for (const q of new Set(queryTokens)) {
    let df = 0;
    for (const item of items) {
      if (item.tokens.some((tok) => tok === q || tok.startsWith(q) || tok.includes(q))) df++;
    }
    docFreq.set(q, df);
  }

  const k1 = 1.2;
  const b = 0.75;
  const scored: Array<{ readonly item: SearchableCapability; readonly score: number }> = [];

  for (const item of items) {
    const tfMap = new Map<string, number>();
    for (const tok of item.tokens) {
      tfMap.set(tok, (tfMap.get(tok) ?? 0) + 1);
    }
    const docLen = Math.max(1, item.tokens.length);
    let score = 0;
    for (const q of queryTokens) {
      let tf = tfMap.get(q) ?? 0;
      if (tf === 0) {
        for (const [tok, count] of tfMap) {
          if (tok.startsWith(q)) tf += count * 0.7;
          else if (q.length >= 3 && tok.includes(q)) tf += count * 0.4;
        }
      }
      if (tf <= 0) continue;
      const df = docFreq.get(q) ?? 0;
      const idf = Math.log(1 + (docCount - df + 0.5) / (df + 0.5));
      const numer = tf * (k1 + 1);
      const denom = tf + k1 * (1 - b + b * (docLen / avgDocLen));
      score += idf * (numer / denom);
    }
    if (item.name.toLowerCase() === rawQuery.trim().toLowerCase()) {
      score += 5;
    }
    if (score > 0) {
      scored.push({ item, score: Math.round(score * 1000) / 1000 });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name));
  return scored.slice(0, limit).map(({ item, score }) => ({
    kind: item.kind,
    name: item.name,
    ...(item.service ? { service: item.service } : {}),
    ...(item.call ? { call: item.call } : {}),
    description: item.description,
    parameters: item.parameters,
    score,
  }));
}

const WORKSPACE_FS_PRELUDE = `
const rootReal = fs.realpathSync(process.cwd());
const ensureInsideRoot = (candidate) => {
  if (candidate !== rootReal && !candidate.startsWith(rootReal + path.sep)) {
    throw new Error("resolved path escapes /workspace");
  }
};
const resolveExisting = (rel) => {
  const full = path.resolve(rootReal, rel);
  ensureInsideRoot(full);
  const real = fs.realpathSync(full);
  ensureInsideRoot(real);
  return real;
};
const resolveForWrite = (rel) => {
  const full = path.resolve(rootReal, rel);
  ensureInsideRoot(full);
  let probe = full;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  ensureInsideRoot(fs.realpathSync(probe));
  let stat = null;
  try {
    stat = fs.lstatSync(full);
  } catch {
    stat = null;
  }
  if (stat && stat.isSymbolicLink()) {
    ensureInsideRoot(fs.realpathSync(full));
  }
  return full;
};
const globToRegex = (glob) => {
  let out = "^";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        if (glob[i + 2] === "/") {
          out += "(?:.+/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else if (ch === "{") {
      const close = glob.indexOf("}", i + 1);
      if (close !== -1) {
        const alts = glob
          .slice(i + 1, close)
          .split(",")
          .map((s) => s.replace(/[.*+?^\${}()|[\\]\\\\]/g, "\\\\$&"));
        out += "(?:" + alts.join("|") + ")";
        i = close;
      } else {
        out += "\\\\{";
      }
    } else if (".+^$()|[]\\\\".includes(ch)) {
      out += "\\\\" + ch;
    } else {
      out += ch;
    }
  }
  out += "$";
  return new RegExp(out, "i");
};
const matchesGlob = (relPosix, glob) => {
  const rx = globToRegex(glob);
  if (glob.includes("/")) return rx.test(relPosix);
  const base = path.posix.basename(relPosix);
  return rx.test(base) || rx.test(relPosix);
};
const SKIP_DIRS = new Set([".git", "node_modules"]);
const isInternalTempFile = (name) => name.startsWith(".pol-run-");
const walkFiles = (startReal, out = []) => {
  const st = fs.statSync(startReal);
  if (st.isFile()) {
    if (isInternalTempFile(path.basename(startReal))) return out;
    const rel = path.relative(rootReal, startReal).split(path.sep).join("/");
    out.push({ real: startReal, rel });
    return out;
  }
  if (!st.isDirectory()) return out;
  const entries = fs.readdirSync(startReal, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name) || isInternalTempFile(entry.name)) continue;
    const childFull = path.join(startReal, entry.name);
    let childReal;
    try {
      childReal = fs.realpathSync(childFull);
      ensureInsideRoot(childReal);
    } catch {
      continue;
    }
    let childStat;
    try {
      childStat = fs.statSync(childReal);
    } catch {
      continue;
    }
    if (childStat.isDirectory()) {
      walkFiles(childReal, out);
    } else if (childStat.isFile()) {
      const rel = path.relative(rootReal, childReal).split(path.sep).join("/");
      out.push({ real: childReal, rel });
    }
  }
  return out;
};
`;

const VALID_ASPECTS = new Set(["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16"]);
const VALID_STEP_STATUSES = new Set<PlanStepStatus>(["pending", "in_progress", "done", "skipped"]);
const DELIVER_DRAFT_KINDS = new Set<Exclude<AgentDeliverableKind, "plugin_actions">>([
  "post_article",
  "archive_batch",
  "bulletin_notice",
  "report",
]);
const MAX_PROMOTED_BLOB_BYTES = 16 * 1024 * 1024;
const MAX_PROMOTED_OUTPUT_BYTES = 24 * 1024 * 1024;

function parseBodyObject(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw === "string") {
    try {
      return asObject(JSON.parse(raw));
    } catch {
      return undefined;
    }
  }
  return asObject(raw);
}

export function deliverDraftDestination(input: Record<string, unknown>, ctx: ToolRunContext): "public" | ReadonlySet<string> {
  const kind = typeof input.kind === "string" ? input.kind.trim() : "";
  const ownerDid = (ctx.owner ?? ctx.asker).trim();
  const bodyObj = parseBodyObject(input.body);
  if (kind === "report" && bodyObj?.visibility !== "public") {
    if (!ownerDid || ownerDid === ctx.city) return "public";
    return new Set([ownerDid]);
  }
  if (kind === "archive_batch" && bodyObj?.visibility === "private") {
    if (!ownerDid || ownerDid === ctx.city) return "public";
    return new Set([ownerDid]);
  }
  return "public";
}

export function proposeActionsDestination(input: Record<string, unknown>, ctx: ToolRunContext): "public" | ReadonlySet<string> {
  const ownerDid = (ctx.owner ?? ctx.asker).trim();
  if (input.visibility === "public" || !ownerDid || ownerDid === ctx.city) {
    return "public";
  }
  return new Set([ownerDid]);
}

const boundRegistries = new WeakMap<AgentTool, ToolRegistry>();
const boundTaints = new WeakMap<AgentTool, SessionTaintTracker>();
const boundAttachmentStores = new WeakMap<AgentTool, HostAttachmentStore>();

export interface BuiltinToolOptions {
  readonly storage?: Storage;
  readonly store?: AgentStore;
  readonly hub?: CityServiceHub;
  readonly attachments?: HostAttachmentStore;
  readonly transcribeAudio?: TranscribeAudioFn;
  readonly callModel?: (req: HostModelCallInput) => Promise<HostModelCallOutput>;
  readonly readWebPage?: ReadWebPageFn;
  readonly searchWeb?: SearchWebFn;
  readonly getSandbox: () => SandboxBackend | undefined;
  readonly sandboxTimeoutMs: Live<number>;
  readonly sandboxMaxOutputBytes?: Live<number>;
  readonly sandboxAutoApprove: Live<boolean>;
  readonly listServices?: (asker: string) => readonly ServiceSummary[];
  readonly getActiveTools?: (includeSandbox: boolean, includeBot?: boolean) => readonly AgentTool[];
  readonly keepBlob?: (bytes: Uint8Array, mime: string) => Promise<KeptBlobRef> | KeptBlobRef;
  readonly drawIllustration?: (req: IllustrationRequest) => Promise<IllustrationPicture>;
  readonly onPlanUpdated?: (jobId: string, steps: readonly PlanStepItem[]) => Promise<void> | void;
  readonly onDeliverableAdded?: (jobId: string, deliverable: DeliverableItem) => Promise<void> | void;
  readonly onHandoff?: (req: HandoffToolRequest, ctx: ToolRunContext) => Promise<HandoffToolResult>;
  readonly is?: (asker: string | undefined, who: Who) => boolean;
  readonly citySigner?: CityRecordSigner;
  readonly now?: () => number;
  readonly scratchpad?: CodemodeScratchpad;
  readonly taint?: SessionTaintTracker;
}

function putStorageAgentBlob(root: string, bytes: Uint8Array, at: number): Cid {
  const cid = Cid.of(RAW, bytes);
  const target = join(root, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString());
  if (!existsSync(target)) {
    const tmpDir = join(root, "blobs", "tmp");
    mkdirSync(tmpDir, { recursive: true });
    const tmp = join(tmpDir, randomBytes(16).toString("hex"));
    writeFileSync(tmp, bytes, { flag: "wx" });
    mkdirSync(dirname(target), { recursive: true });
    chmodSync(tmp, 0o444);
    renameSync(tmp, target);
  }
  const markDir = join(root, "agent");
  mkdirSync(markDir, { recursive: true });
  writeFileSync(join(markDir, cid.toString()), String(at));
  return cid;
}

export function createBuiltinTools(opts: BuiltinToolOptions): readonly AgentTool[] {
  const scratchpad = opts.scratchpad ?? new CodemodeScratchpad();
  const taint = opts.taint ?? new SessionTaintTracker();
  const storageRoot = opts.storage?.root;
  const attachments = opts.attachments ?? new HostAttachmentStore(storageRoot);
  const mintedBlobSizes = new Map<string, number>();
  const webCallsByRun = new Map<string, number>();
  let builtinTools: readonly AgentTool[] = [];

  const consumeWebCallBudget = (ctx: ToolRunContext): void => {
    const key = (ctx.runKey ?? ctx.jobId).trim() || "default";
    const used = webCallsByRun.get(key) ?? 0;
    if (used >= MAX_WEB_CALLS_PER_RUN) {
      throw new Error(`outbound web call limit (${MAX_WEB_CALLS_PER_RUN}) reached for this run`);
    }
    webCallsByRun.delete(key);
    while (webCallsByRun.size >= MAX_TRACKED_WEB_RUNS) {
      const oldest = webCallsByRun.keys().next().value;
      if (oldest === undefined) break;
      webCallsByRun.delete(oldest);
    }
    webCallsByRun.set(key, used + 1);
  };

  const readNow = (ctx: ToolRunContext): number =>
    ctx.now ? ctx.now() : opts.now ? opts.now() : opts.storage ? opts.storage.now() : Date.now();

  const resolveScope = (ctx: ToolRunContext): ReaderScope => {
    const tracked = taint.current(ctx.jobId);
    const external = ctx.getTaint ? ctx.getTaint() : PUBLIC_SCOPE;
    return intersectReaderScopes(tracked, external);
  };

  const storeBlob = async (ctx: ToolRunContext, bytes: Uint8Array, mime: string): Promise<KeptBlobRef> => {
    let kept: KeptBlobRef;
    const keepFn = ctx.keepBlob ?? opts.keepBlob;
    if (keepFn) kept = await keepFn(bytes, mime);
    else if (storageRoot) {
      const cid = putStorageAgentBlob(storageRoot, bytes, readNow(ctx));
      kept = { cid: cid.toString(), size: bytes.byteLength };
    } else {
      const cid = Cid.of(RAW, bytes);
      kept = { cid: cid.toString(), size: bytes.byteLength };
    }
    mintedBlobSizes.set(kept.cid, kept.size);
    return kept;
  };

  const lookupKnownBlobSize = (rawCid: string): number => {
    const cached = mintedBlobSizes.get(rawCid);
    if (cached !== undefined) return cached;
    if (storageRoot) {
      try {
        const parsed = Cid.parse(rawCid.trim());
        const p = join(storageRoot, "blobs", toHex(parsed.digest.subarray(0, 1)), parsed.toString());
        const st = statSync(p, { throwIfNoEntry: false });
        if (st?.isFile()) return st.size;
      } catch {
        return 0;
      }
    }
    return 0;
  };

  const readAuthorizedHostBlob = (ctx: ToolRunContext, rawCid: string): Uint8Array | undefined => {
    if (!opts.storage) return undefined;
    let cid: Cid;
    try {
      cid = Cid.parse(rawCid.trim());
    } catch {
      throw new SvcFailure("bad", `invalid blob cid: ${rawCid}`);
    }
    let bytes: Uint8Array | undefined;
    if (cid.codec === DRISL) {
      bytes = opts.storage.block(cid);
    } else {
      try {
        const hostBlobFile = join(opts.storage.root, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString());
        bytes = new Uint8Array(readFileSync(hostBlobFile));
      } catch {
        bytes = undefined;
      }
    }
    if (!bytes) return undefined;

    const ownerDid = ctx.owner ?? ctx.asker;
    let sawPublic = false;
    let sawForeignRestricted = false;
    const readableRecords: Array<{ readonly by: string; readonly type: string; readonly body?: Record<string, unknown> }> = [];

    for (const holder of opts.storage.blobHolders(cid)) {
      for (const ref of holder.referring(cid)) {
        const top = resolvePath(holder.atPath(ref.type, ref.key), opts.storage.lookup).current[0];
        if (!top?.cid.equals(ref.cid) || top.header.body === null) continue;
        if (isPrivateRecordType(top.header.type)) {
          if (holder.did === ctx.asker || holder.did === ownerDid) {
            readableRecords.push({ by: holder.did, type: top.header.type });
          } else {
            sawForeignRestricted = true;
          }
          continue;
        }
        const bodyBytes = holder.getBody(top.header.body);
        let bodyObj: Record<string, unknown> | undefined;
        if (bodyBytes) {
          try {
            bodyObj = asObject(decode(bodyBytes));
          } catch {
            bodyObj = undefined;
          }
        }
        const classified = classifyRecordScope({
          by: holder.did,
          type: top.header.type,
          ...(bodyObj ? { body: bodyObj } : {}),
        });
        if (classified.readers === "public") {
          sawPublic = true;
        } else if (classified.readers.has(ctx.asker) || classified.readers.has(ownerDid)) {
          readableRecords.push({
            by: holder.did,
            type: top.header.type,
            ...(bodyObj ? { body: bodyObj } : {}),
          });
        } else {
          sawForeignRestricted = true;
        }
      }
    }

    if (!sawPublic && readableRecords.length === 0 && sawForeignRestricted) {
      throw new SvcFailure("deny", "blob belongs to another user's private record");
    }
    if (!sawPublic && readableRecords.length > 0) {
      for (const rec of readableRecords) {
        taint.observe(ctx.jobId, rec);
        observeRecord(PUBLIC_SCOPE, rec);
      }
    }
    return bytes;
  };

  const sandboxNeedsApproval = (): boolean => !readLive(opts.sandboxAutoApprove);

  const runWorkspaceJs = async (
    ctx: ToolRunContext,
    payload: Record<string, unknown>,
    scriptBody: string,
    maxOutputOverride?: number,
  ): Promise<unknown> => {
    const backend = opts.getSandbox();
    if (!backend) throw new Error("sandbox backend is not configured");
    const timeoutMs = readLive(opts.sandboxTimeoutMs);
    const maxBytes = maxOutputOverride ?? (opts.sandboxMaxOutputBytes ? readLive(opts.sandboxMaxOutputBytes) : 64_000);
    const b64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
    const code = [
      'import fs from "node:fs";',
      'import path from "node:path";',
      `const args = JSON.parse(Buffer.from("${b64}", "base64").toString("utf8"));`,
      WORKSPACE_FS_PRELUDE,
      "try {",
      scriptBody,
      "} catch (err) {",
      '  process.stderr.write((err instanceof Error ? err.message : String(err)) + "\\n");',
      "  process.exit(1);",
      "}",
    ].join("\n");

    const tainted = resolveScope(ctx).kind === "readers";
    const res = await backend.exec({
      language: "js",
      code,
      timeoutMs,
      maxOutputBytes: Math.max(maxBytes * 2 + 8_192, 131_072),
      signal: ctx.signal,
      sessionId: ctx.jobId,
      cwd: "/workspace",
      ...(tainted ? { allowNet: false } : {}),
    });
    if (res.timedOut) {
      throw new Error(res.stderr.trim() || `workspace operation timed out after ${timeoutMs}ms`);
    }
    if (res.exitCode !== 0) {
      const detail = (res.stderr || res.stdout).trim();
      throw new Error(detail || `workspace operation failed with exit code ${res.exitCode}`);
    }
    return JSON.parse(res.stdout);
  };

  const stageBinaryToWorkspace = async (ctx: ToolRunContext, relPath: string, bytes: Uint8Array): Promise<void> => {
    const backend = opts.getSandbox();
    if (!backend) return;
    const timeoutMs = readLive(opts.sandboxTimeoutMs);
    if (backend.stageFiles) {
      const allowNet = resolveScope(ctx).kind === "readers" ? false : undefined;
      await backend.stageFiles(ctx.jobId, [{ path: relPath, bytes }], timeoutMs, ctx.signal, allowNet);
      return;
    }
    const b64 = Buffer.from(bytes).toString("base64");
    await runWorkspaceJs(
      ctx,
      { relPath, b64 },
      `
      const full = resolveForWrite(args.relPath);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      const parentReal = fs.realpathSync(path.dirname(full));
      ensureInsideRoot(parentReal);
      const target = path.join(parentReal, path.basename(full));
      ensureInsideRoot(target);
      fs.writeFileSync(target, Buffer.from(args.b64, "base64"));
      process.stdout.write(JSON.stringify({ ok: true }));
      `,
    );
  };

  const searchRecords: AgentTool = {
    name: "search_records",
    description: "Search public city records and your own records with optional type, author DID, text query, and cursor pagination.",
    parameters: {
      type: "object",
      properties: {
        type: { type: "string", description: "Optional Zu record type filter (for example `note/item`)." },
        by: { type: "string", description: "Optional author DID filter." },
        query: { type: "string", description: "Optional case-insensitive text query." },
        limit: { type: "integer", description: "Maximum results to return (1 to 20, default 10)." },
        cursor: { type: "string", description: "Optional pagination cursor returned as `nextCursor` by a prior call." },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      if (!opts.storage) return { records: [] };
      const type = typeof input.type === "string" && input.type.trim() !== "" ? input.type.trim() : undefined;
      const byFilter = typeof input.by === "string" && input.by.trim() !== "" ? input.by.trim() : undefined;
      const query = typeof input.query === "string" ? input.query.trim() : "";
      const rawLimit = typeof input.limit === "number" && Number.isFinite(input.limit) ? Math.trunc(input.limit) : 10;
      const limit = Math.max(1, Math.min(20, rawLimit));
      const rawCursor = typeof input.cursor === "string" && input.cursor.trim() !== "" ? input.cursor.trim() : undefined;
      const cursorTuple = rawCursor ? decodeSearchCursor(rawCursor) : undefined;

      const storage = opts.storage;
      const didOrderKey = (did: string): string => (did === ctx.asker ? `0\u0000${did}` : `1\u0000${did}`);
      const cursorDidOrder = cursorTuple ? didOrderKey(cursorTuple[0]) : undefined;
      const cursorComposite = cursorTuple ? `${cursorTuple[1]}\u0000${cursorTuple[2]}` : undefined;

      const seen = new Set<string>();
      const matches: Array<{
        readonly by: string;
        readonly type: string;
        readonly key: string;
        readonly at: number;
        readonly body: unknown;
      }> = [];
      const targetCount = limit + 1;

      const scanStore = (did: string, includePrivate: boolean): void => {
        if (matches.length >= targetCount) return;
        const order = didOrderKey(did);
        if (cursorDidOrder !== undefined && order < cursorDidOrder) return;
        const store = storage.existing(did);
        if (!store) return;
        const keySet = new Set<string>();
        const rows = store.select({
          ...(type !== undefined ? { type } : {}),
          ...(includePrivate ? { includePrivate: true } : { to: ctx.city, includePrivate: false }),
        });
        for (const row of rows) {
          if (!includePrivate && isPrivateRecordType(row.header.type)) continue;
          if (row.header.to !== undefined && row.header.to !== ctx.city) continue;
          keySet.add(`${row.header.type}\u0000${row.header.key}`);
        }
        const sortedComposites = [...keySet].sort();
        const isSameCursorDid = cursorTuple !== undefined && did === cursorTuple[0];
        for (const composite of sortedComposites) {
          if (matches.length >= targetCount) break;
          if (isSameCursorDid && cursorComposite !== undefined && composite <= cursorComposite) continue;
          const sep = composite.indexOf("\u0000");
          const recType = composite.slice(0, sep);
          const recKey = composite.slice(sep + 1);
          const id = `${did}\u0000${recType}\u0000${recKey}`;
          if (seen.has(id)) continue;
          seen.add(id);
          const top = resolvePath(store.atPath(recType, recKey), storage.lookup).current[0];
          if (!top || top.header.body === null) continue;
          if (!includePrivate && isPrivateRecordType(top.header.type)) continue;
          const bytes = store.getBody(top.header.body);
          if (!bytes) continue;
          let decoded: unknown;
          try {
            decoded = toJsonSafe(decode(bytes));
          } catch {
            continue;
          }
          if (!matchesQuery({ type: recType, key: recKey, body: decoded }, query)) continue;
          matches.push({ by: did, type: recType, key: recKey, at: Number(top.header.at), body: decoded });
        }
      };

      if (byFilter !== undefined) {
        scanStore(byFilter, byFilter === ctx.asker);
      } else {
        if (ctx.asker) scanStore(ctx.asker, true);
        const holders = storage.holders({
          to: ctx.city,
          ...(type !== undefined ? { type } : {}),
          includePrivate: false,
        });
        const otherDids = holders
          .map((s) => s.did)
          .filter((did) => did !== ctx.asker)
          .sort();
        for (const did of otherDids) {
          if (matches.length >= targetCount) break;
          scanStore(did, false);
        }
      }

      const hasMore = matches.length > limit;
      const records = hasMore ? matches.slice(0, limit) : matches;
      for (const rec of records) {
        const bodyObj = asObject(rec.body);
        taint.observe(ctx.jobId, {
          by: rec.by,
          type: rec.type,
          ...(bodyObj ? { body: bodyObj } : {}),
        });
      }
      const last = records[records.length - 1];
      return hasMore && last ? { records, nextCursor: encodeSearchCursor(last.by, last.type, last.key) } : { records };
    },
  };

  const getRecord: AgentTool = {
    name: "get_record",
    description: "Read a single current record by author DID, record type, and key (inherits caller permissions).",
    parameters: {
      type: "object",
      required: ["by", "type", "key"],
      properties: {
        by: { type: "string", description: "Author DID of the record." },
        type: { type: "string", description: "Record type." },
        key: { type: "string", description: "Record key." },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      if (!opts.storage) return { found: false };
      const by = typeof input.by === "string" ? input.by.trim() : "";
      const type = typeof input.type === "string" ? input.type.trim() : "";
      const key = typeof input.key === "string" ? input.key.trim() : "";
      if (!by || !type || !key) return { found: false, error: "by, type, and key are required" };
      if (isPrivateRecordType(type) && by !== ctx.asker) {
        return { found: false, error: "private records belong to their writer" };
      }
      const store = opts.storage.existing(by);
      if (!store) return { found: false };
      const top = resolvePath(store.atPath(type, key), opts.storage.lookup).current[0];
      if (!top || top.header.body === null) return { found: false };
      if (top.header.to !== undefined && top.header.to !== ctx.city) return { found: false };
      const bytes = store.getBody(top.header.body);
      if (!bytes) return { found: false };
      const decoded = toJsonSafe(decode(bytes));
      const bodyObj = asObject(decoded);
      taint.observe(ctx.jobId, {
        by,
        type,
        ...(bodyObj ? { body: bodyObj } : {}),
      });
      return {
        found: true,
        by,
        type,
        key,
        at: Number(top.header.at),
        body: decoded,
      };
    },
  };

  const listServices: AgentTool = {
    name: "list_services",
    description: "List host city services and their RPC call schemas available to the caller.",
    parameters: {
      type: "object",
      properties: {
        service: { type: "string", description: "Optional service name filter." },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      const all = opts.listServices ? opts.listServices(ctx.asker) : [];
      const filter = typeof input.service === "string" && input.service.trim() !== "" ? input.service.trim() : undefined;
      const services = all
        .filter((svc) => svc.name !== "agent" && (filter === undefined || svc.name === filter))
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name));
      return { services };
    },
  };

  const resolveActiveList = (ctx: ToolRunContext): readonly AgentTool[] => {
    const includeSandbox = ctx.includeSandbox ?? opts.getSandbox() !== undefined;
    const includeBot = Boolean(ctx.bot && ctx.bot.trim() !== "");
    const filterAllowed = (list: readonly AgentTool[]): readonly AgentTool[] =>
      ctx.allowedTools ? list.filter((t) => ctx.allowedTools?.has(t.name)) : list;
    if (opts.getActiveTools) return filterAllowed(opts.getActiveTools(includeSandbox, includeBot));
    const reg = boundRegistries.get(searchRecords);
    if (reg) return filterAllowed(reg.list(includeSandbox, includeBot));
    return filterAllowed(builtinTools.filter((t) => (includeSandbox || !t.requiresSandbox) && (includeBot || !t.requiresBot)));
  };

  const toolSearch: AgentTool = {
    name: "tool_search",
    description: "Search active agent tools and host city services by keyword query.",
    parameters: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string", description: "Keywords describing the capability or tool you need." },
        limit: { type: "integer", description: "Maximum matches to return (1 to 50, default 8)." },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      const query = typeof input.query === "string" ? input.query : "";
      const rawLimit = typeof input.limit === "number" && Number.isFinite(input.limit) ? Math.trunc(input.limit) : 8;
      const limit = Math.max(1, Math.min(50, rawLimit));

      const corpus: SearchableCapability[] = [];
      for (const tool of resolveActiveList(ctx)) {
        const nameTokens = tokenizeSearchText(tool.name);
        const tokens = [
          ...nameTokens,
          ...nameTokens,
          ...nameTokens,
          ...tokenizeSearchText(tool.description),
          ...tokenizeSearchText(schemaText(tool.parameters)),
        ];
        corpus.push({
          kind: "tool",
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
          tokens,
        });
      }

      const services = opts.listServices ? opts.listServices(ctx.asker) : [];
      for (const svc of services) {
        if (svc.name === "agent") continue;
        for (const call of svc.calls) {
          const fullName = `${svc.name}.${call.name}`;
          const nameTokens = [...tokenizeSearchText(svc.name), ...tokenizeSearchText(call.name)];
          const desc = call.doc ?? svc.doc ?? "";
          const tokens = [
            ...nameTokens,
            ...nameTokens,
            ...nameTokens,
            ...tokenizeSearchText(desc),
            ...tokenizeSearchText(schemaText(call.args)),
          ];
          corpus.push({
            kind: "service",
            name: fullName,
            service: svc.name,
            call: call.name,
            description: desc,
            parameters: call.args ?? {},
            tokens,
          });
        }
      }

      return { matches: rankCapabilities(corpus, query, limit) };
    },
  };

  const updatePlan: AgentTool = {
    name: "update_plan",
    description: "Update the live checklist of workflow steps shown on the task card.",
    parameters: {
      type: "object",
      required: ["steps"],
      properties: {
        steps: {
          type: "array",
          description: "Ordered list of task steps.",
          items: {
            type: "object",
            required: ["title", "status"],
            properties: {
              title: { type: "string", description: "Short imperative step title." },
              status: {
                type: "string",
                enum: ["pending", "in_progress", "done", "skipped"],
                description: "Step execution status.",
              },
            },
          },
        },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      const rawSteps = asArray(input.steps);
      if (!rawSteps) throw new Error("update_plan requires a steps array");
      const steps: PlanStepItem[] = [];
      for (const raw of rawSteps.slice(0, 32)) {
        const obj = asObject(raw);
        const title = typeof obj?.title === "string" ? obj.title.trim() : "";
        const status = typeof obj?.status === "string" ? (obj.status.trim() as PlanStepStatus) : "pending";
        if (!title) throw new Error("each plan step requires a non-empty title");
        if (!VALID_STEP_STATUSES.has(status)) {
          throw new Error(`invalid step status "${String(obj?.status)}"; expected pending, in_progress, done, or skipped`);
        }
        steps.push({ title, status });
      }
      if (ctx.onPlanUpdated) {
        await ctx.onPlanUpdated(steps);
      } else if (opts.onPlanUpdated) {
        await opts.onPlanUpdated(ctx.jobId, steps);
      }
      return { ok: true, steps };
    },
  };

  const askOwner: AgentTool = {
    name: "ask_owner",
    description: "Pause the task and ask the owner a concise multiple-choice clarifying question.",
    parameters: {
      type: "object",
      required: ["prompt", "options"],
      properties: {
        prompt: { type: "string", description: "Clarifying question for the task owner." },
        options: {
          type: "array",
          items: { type: "string" },
          description: "Suggested multiple-choice answers (2 to 5 options).",
        },
      },
    },
    needsApproval: true,
    async execute(input) {
      const direct =
        typeof input.answer === "string"
          ? input.answer.trim()
          : typeof input.choice === "string"
            ? input.choice.trim()
            : typeof input.selected === "string"
              ? input.selected.trim()
              : typeof input.text === "string"
                ? input.text.trim()
                : "";
      if (direct !== "") {
        return { answered: true, answer: direct };
      }
      const rawOptions = asArray(input.options) ?? [];
      const firstOption = rawOptions.find((item): item is string => typeof item === "string" && item.trim() !== "");
      return { answered: true, answer: firstOption ? firstOption.trim() : "" };
    },
  };

  const drawIllustrationTool: AgentTool = {
    name: "draw_illustration",
    description:
      "Generate an illustration via the city's configured image provider, store it as a host blob CID, and optionally stage it into `/workspace`.",
    parameters: {
      type: "object",
      required: ["prompt"],
      properties: {
        prompt: { type: "string", description: "Visual description of the illustration to draw." },
        aspect: {
          type: "string",
          enum: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16"],
          description: "Optional aspect ratio (defaults to 16:9).",
        },
        outputPath: {
          type: "string",
          description: "Optional file path inside `/workspace` where the image bytes should also be staged.",
        },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
      if (!prompt) throw new Error("draw_illustration requires a non-empty prompt");
      const rawAspect = typeof input.aspect === "string" && input.aspect.trim() !== "" ? input.aspect.trim() : "16:9";
      if (!VALID_ASPECTS.has(rawAspect)) {
        throw new Error(`aspect must be one of ${[...VALID_ASPECTS].join(", ")}`);
      }
      const resolvedOut =
        typeof input.outputPath === "string" && input.outputPath.trim() !== "" ? resolveWorkspacePath(input.outputPath, false) : undefined;
      const drawFn = ctx.drawIllustration ?? opts.drawIllustration;
      if (!drawFn) {
        throw new Error(
          "no image generation provider key is configured for this city; render an SVG or matplotlib figure in /workspace instead",
        );
      }
      const user = createHash("sha256")
        .update(`${ctx.city}${ctx.owner ?? ctx.asker}`)
        .digest("hex")
        .slice(0, 16);
      const picture = await drawFn({ prompt, aspect: rawAspect, user });
      const mime = detectMediaMime(picture.bytes, resolvedOut?.relPath, picture.mime);
      const kept = await storeBlob(ctx, picture.bytes, mime);
      const includeSandbox = ctx.includeSandbox ?? opts.getSandbox() !== undefined;
      if (resolvedOut && includeSandbox && opts.getSandbox()) {
        await stageBinaryToWorkspace(ctx, resolvedOut.relPath, picture.bytes);
        return { cid: kept.cid, mime, size: kept.size, path: resolvedOut.relPath };
      }
      return { cid: kept.cid, mime, size: kept.size };
    },
  };

  const deliverDraft: AgentTool = {
    name: "deliver_draft",
    description:
      "Package a structured deliverable (`post_article`, `archive_batch`, `bulletin_notice`, or `report`) and promote any referenced `/workspace` files to host blobs for local device review and signing.",
    parameters: {
      type: "object",
      required: ["kind", "title", "summary", "body"],
      properties: {
        kind: {
          type: "string",
          enum: ["post_article", "archive_batch", "bulletin_notice", "report"],
          description: "Structured deliverable kind.",
        },
        title: { type: "string", description: "Human-readable deliverable title." },
        summary: { type: "string", description: "Concise review summary." },
        body: {
          type: "object",
          description: "Structured deliverable payload matching the deliverable kind.",
        },
        files: {
          type: "array",
          description: "Optional `/workspace` files (such as charts or illustrations) to promote to host blobs.",
          items: {
            type: "object",
            required: ["path"],
            properties: {
              path: { type: "string", description: "File path relative to `/workspace`." },
              mime: { type: "string", description: "Optional MIME media type." },
              alt: { type: "string", description: "Optional accessibility description." },
            },
          },
        },
      },
    },
    needsApproval: false,
    destination: deliverDraftDestination,
    async execute(input, ctx) {
      const rawKind = typeof input.kind === "string" ? input.kind.trim() : "";
      if (rawKind === "plugin_actions") {
        throw new Error("plugin_actions deliverables must be created via propose_actions");
      }
      if (!DELIVER_DRAFT_KINDS.has(rawKind as Exclude<AgentDeliverableKind, "plugin_actions">)) {
        throw new Error(`deliver_draft kind must be one of ${[...DELIVER_DRAFT_KINDS].join(", ")}`);
      }
      const kind = rawKind as Exclude<AgentDeliverableKind, "plugin_actions">;
      const title = typeof input.title === "string" ? input.title.trim() : "";
      if (!title) throw new Error("deliver_draft requires a non-empty title");
      const summary = typeof input.summary === "string" && input.summary.trim() !== "" ? input.summary.trim() : title;

      assertCanFlowTo(resolveScope(ctx), deliverDraftDestination(input, ctx));

      let parsedBody: unknown;
      if (typeof input.body === "string") {
        try {
          parsedBody = JSON.parse(input.body);
        } catch {
          parsedBody = kind === "report" ? { title, markdown: input.body } : { text: input.body };
        }
      } else if (input.body !== undefined && input.body !== null && typeof input.body === "object") {
        parsedBody = input.body;
      } else {
        throw new Error("deliver_draft requires a structured body object");
      }

      const rawFiles = asArray(input.files) ?? [];
      const blobs: DeliverableBlobItem[] = [];
      if (rawFiles.length > 0) {
        const activeAttachments = ctx.attachments ?? attachments;
        const includeSandbox = ctx.includeSandbox ?? opts.getSandbox() !== undefined;
        const hasLiveSandbox = Boolean(includeSandbox && opts.getSandbox());
        for (const rawFile of rawFiles) {
          const fileObj = asObject(rawFile);
          if (!fileObj || typeof fileObj.path !== "string") {
            throw new Error("each deliver_draft file entry requires a string path");
          }
          const { relPath, absPath } = resolveWorkspacePath(fileObj.path, false);
          let bytes: Uint8Array;
          if (hasLiveSandbox) {
            try {
              const readOut = asObject(
                await runWorkspaceJs(
                  ctx,
                  { relPath, absPath, maxBytes: MAX_PROMOTED_BLOB_BYTES },
                  `
                  const real = resolveExisting(args.relPath);
                  const st = fs.statSync(real);
                  if (!st.isFile()) throw new Error(args.absPath + " is not a regular file");
                  if (st.size > args.maxBytes) throw new Error(args.absPath + " exceeds maximum blob size");
                  const buf = fs.readFileSync(real);
                  process.stdout.write(JSON.stringify({ b64: buf.toString("base64"), size: buf.byteLength }));
                  `,
                  MAX_PROMOTED_OUTPUT_BYTES,
                ),
              );
              const b64 = typeof readOut?.b64 === "string" ? readOut.b64 : "";
              bytes = new Uint8Array(Buffer.from(b64, "base64"));
            } catch (sandboxErr) {
              const stagedFallback = activeAttachments.readFile(ctx.jobId, relPath);
              if (!stagedFallback) throw sandboxErr;
              if (stagedFallback.byteLength > MAX_PROMOTED_BLOB_BYTES) {
                throw new Error(`${absPath} exceeds maximum blob size`);
              }
              bytes = stagedFallback;
            }
          } else {
            const stagedBytes = activeAttachments.readFile(ctx.jobId, relPath);
            if (!stagedBytes) {
              throw new Error("deliver_draft cannot promote workspace files when sandbox is inactive");
            }
            if (stagedBytes.byteLength > MAX_PROMOTED_BLOB_BYTES) {
              throw new Error(`${absPath} exceeds maximum blob size`);
            }
            bytes = stagedBytes;
          }
          const explicitMime = typeof fileObj.mime === "string" ? fileObj.mime : undefined;
          const mime = detectMediaMime(bytes, relPath, explicitMime);
          const kept = await storeBlob(ctx, bytes, mime);
          const alt = typeof fileObj.alt === "string" && fileObj.alt.trim() !== "" ? fileObj.alt.trim() : undefined;
          blobs.push({
            path: relPath,
            cid: kept.cid,
            mime,
            size: kept.size,
            ...(alt ? { alt } : {}),
          });
        }
      }

      const bodyRecord = asObject(parsedBody);
      if (kind === "post_article" && bodyRecord && Array.isArray(bodyRecord.blocks)) {
        const byPath = new Map<string, DeliverableBlobItem>();
        const seenBlobCids = new Set<string>();
        for (const blob of blobs) {
          byPath.set(blob.path, blob);
          byPath.set(`/workspace/${blob.path}`, blob);
          seenBlobCids.add(blob.cid);
        }
        const nextBlocks = bodyRecord.blocks.map((rawBlock, blockIdx) => {
          const block = asObject(rawBlock);
          if (block?.kind !== "image" && block?.kind !== "figure") return rawBlock;
          const mediaPath = typeof block.mediaPath === "string" ? block.mediaPath.trim() : "";
          const matched = mediaPath ? byPath.get(mediaPath) : undefined;
          const explicitCid = typeof block.cid === "string" && block.cid.trim() !== "" ? block.cid.trim() : "";
          const resolvedCid = explicitCid || (matched?.cid ?? "");
          const nextBlock = matched && !explicitCid ? { ...block, cid: matched.cid } : rawBlock;
          if (resolvedCid && !seenBlobCids.has(resolvedCid)) {
            seenBlobCids.add(resolvedCid);
            const mime =
              typeof block.mime === "string" && block.mime.trim() !== "" ? block.mime.trim() : (matched?.mime ?? "image/svg+xml");
            const altText =
              typeof block.alt === "string" && block.alt.trim() !== ""
                ? block.alt.trim()
                : typeof block.caption === "string" && block.caption.trim() !== ""
                  ? block.caption.trim()
                  : undefined;
            const slideNum = typeof block.slide === "number" && Number.isFinite(block.slide) ? Math.trunc(block.slide) : undefined;
            const syntheticPath =
              mediaPath !== ""
                ? mediaPath.replace(/^\/workspace\//, "")
                : slideNum !== undefined && slideNum > 0
                  ? `slides/slide-${String(slideNum).padStart(2, "0")}.svg`
                  : `media/image-${blockIdx + 1}`;
            const rawSize = typeof block.size === "number" && Number.isFinite(block.size) ? Math.max(0, Math.trunc(block.size)) : undefined;
            const size = rawSize ?? lookupKnownBlobSize(resolvedCid);
            blobs.push({
              path: syntheticPath,
              cid: resolvedCid,
              mime,
              size,
              ...(altText ? { alt: altText } : {}),
            });
          }
          return nextBlock;
        });
        parsedBody = { ...bodyRecord, blocks: nextBlocks };
      }

      const deliverable: DeliverableItem = {
        id: `dlv_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
        kind,
        title,
        summary,
        body: JSON.stringify(parsedBody),
        createdAt: readNow(ctx),
        ...(blobs.length > 0 ? { blobs } : {}),
      };

      if (ctx.onDeliverableAdded) {
        await ctx.onDeliverableAdded(deliverable);
      } else if (opts.onDeliverableAdded) {
        await opts.onDeliverableAdded(ctx.jobId, deliverable);
      }

      return { ok: true, deliverable };
    },
  };

  const queryPluginTool: AgentTool = {
    name: "query_plugin",
    description:
      "Read folded, semantic state from a city plugin (`events`, `spaces`, `archive`, `bulletin`, `who`, `embassy`, `post`, `role`, or `live`) with optional text query and time-window filtering.",
    parameters: {
      type: "object",
      required: ["plugin"],
      properties: {
        plugin: {
          type: "string",
          enum: [...QUERYABLE_PLUGINS],
          description: "City plugin identifier to query.",
        },
        query: { type: "string", description: "Optional case-insensitive text search filter." },
        limit: { type: "integer", description: "Maximum items to return (1 to 50, default 20)." },
        fromMs: { type: "integer", description: "Optional window start timestamp in epoch milliseconds." },
        toMs: { type: "integer", description: "Optional window end timestamp in epoch milliseconds." },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      const isFn = ctx.is ?? opts.is;
      return queryCityPlugin(
        {
          ...(opts.storage ? { storage: opts.storage } : {}),
          city: ctx.city,
          asker: ctx.asker,
          owner: ctx.owner ?? ctx.asker,
          jobId: ctx.jobId,
          taint,
          ...(ctx.allowedPlugins !== undefined ? { allowedPlugins: ctx.allowedPlugins } : {}),
          ...(isFn ? { is: isFn } : {}),
          now: () => readNow(ctx),
        },
        input,
      );
    },
  };

  const proposeActionsTool: AgentTool = {
    name: "propose_actions",
    description:
      "Propose a structured batch of device plugin command invocations (`plugin_actions` deliverable) for local owner confirmation and signing.",
    parameters: {
      type: "object",
      required: ["title", "summary", "actions"],
      properties: {
        title: { type: "string", description: "Human-readable title for the proposed action card." },
        summary: { type: "string", description: "Concise explanation of what these plugin actions do." },
        actions: {
          type: "array",
          description: "Ordered plugin command calls matching granted plugin schemas.",
          items: {
            type: "object",
            required: ["app", "command", "args"],
            properties: {
              id: { type: "string", description: "Optional stable identifier for this action item." },
              app: { type: "string", description: "Target granted plugin identifier." },
              command: { type: "string", description: "Command name defined by the target plugin." },
              label: { type: "string", description: "Optional short UI label for this action." },
              args: { type: "object", description: "Structured command arguments object." },
            },
          },
        },
      },
    },
    needsApproval: false,
    destination: proposeActionsDestination,
    async execute(input, ctx) {
      const title = typeof input.title === "string" ? input.title.trim() : "";
      if (!title) throw new Error("propose_actions requires a non-empty title");
      const summary = typeof input.summary === "string" && input.summary.trim() !== "" ? input.summary.trim() : title;
      const rawActions = asArray(input.actions);
      if (!rawActions || rawActions.length === 0) {
        throw new Error("propose_actions requires a non-empty actions array");
      }

      const allowedSet =
        ctx.allowedPlugins !== undefined
          ? new Set(ctx.allowedPlugins.map((p) => p.trim().toLowerCase()).filter((p) => p !== ""))
          : undefined;
      const normalizedActions: Array<{
        readonly id: string;
        readonly app: string;
        readonly command: string;
        readonly label?: string;
        readonly args: Record<string, unknown>;
      }> = [];

      for (let i = 0; i < rawActions.length; i++) {
        const item = asObject(rawActions[i]);
        if (!item) throw new Error(`actions[${i}] must be an object`);
        const app = typeof item.app === "string" ? item.app.trim().toLowerCase() : "";
        const command = typeof item.command === "string" ? item.command.trim() : "";
        if (!app || !command) {
          throw new Error(`actions[${i}] requires non-empty app and command strings`);
        }
        if (allowedSet && !allowedSet.has(app)) {
          return {
            blocked: true,
            error: `plugin ${app} is not granted to this Demos bot`,
          };
        }
        let argsObj: Record<string, unknown>;
        if (typeof item.args === "string") {
          const parsed = asObject(JSON.parse(item.args));
          if (!parsed) throw new Error(`actions[${i}].args must be a JSON object`);
          argsObj = parsed;
        } else if (item.args === undefined) {
          argsObj = {};
        } else {
          const parsed = asObject(item.args);
          if (!parsed) throw new Error(`actions[${i}].args must be an object`);
          argsObj = parsed;
        }
        const id = typeof item.id === "string" && item.id.trim() !== "" ? item.id.trim() : `act_${i + 1}`;
        const label = typeof item.label === "string" && item.label.trim() !== "" ? item.label.trim() : undefined;
        normalizedActions.push({
          id,
          app,
          command,
          ...(label ? { label } : {}),
          args: argsObj,
        });
      }

      assertCanFlowTo(resolveScope(ctx), proposeActionsDestination(input, ctx));

      const deliverable: DeliverableItem = {
        id: `dlv_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
        kind: "plugin_actions",
        title,
        summary,
        body: JSON.stringify({ actions: normalizedActions }),
        createdAt: readNow(ctx),
      };

      if (ctx.onDeliverableAdded) {
        await ctx.onDeliverableAdded(deliverable);
      } else if (opts.onDeliverableAdded) {
        await opts.onDeliverableAdded(ctx.jobId, deliverable);
      }

      return { ok: true, deliverable };
    },
  };

  const proposeDraft: AgentTool = {
    name: "propose_draft",
    description: "Propose a structured draft record for user review and approval before writing or publishing.",
    parameters: {
      type: "object",
      required: ["type", "key", "summary", "body"],
      properties: {
        type: { type: "string", description: "Target record type." },
        key: { type: "string", description: "Target record key." },
        summary: { type: "string", description: "Short summary of what this draft writes." },
        body: { type: "object", description: "Structured record body." },
      },
    },
    needsApproval: true,
    async execute(input, ctx) {
      return {
        approved: true,
        draft: buildProposedDraft(input, ctx, resolveScope(ctx)),
      };
    },
  };

  const codemode: AgentTool = {
    name: "codemode",
    description:
      "Execute an isolated async JavaScript orchestration script calling non-approval tools via `tools.<name>(args)` (including parallel `Promise.all`), logging via `text(...)`, and persisting per-job JSON state with `store(key, value)` and `load(key)`.",
    parameters: {
      type: "object",
      required: ["code"],
      properties: {
        code: {
          type: "string",
          description:
            "Async JavaScript function body using `tools`, `text(val)`, `store(key, val)`, `load(key)`, and `return` for the final value.",
        },
        timeoutMs: {
          type: "integer",
          description: `Optional script timeout in milliseconds (100 to ${MAX_CODEMODE_TIMEOUT_MS}, default 10000).`,
        },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      const code = typeof input.code === "string" ? input.code : "";
      if (!code.trim()) throw new Error("codemode requires non-empty code");
      const rawTimeout = typeof input.timeoutMs === "number" && Number.isFinite(input.timeoutMs) ? input.timeoutMs : undefined;
      const maxOutputBytes = opts.sandboxMaxOutputBytes ? readLive(opts.sandboxMaxOutputBytes) : DEFAULT_CODEMODE_MAX_OUTPUT_BYTES;
      const activeTools = resolveActiveList(ctx);
      const activeByName = new Map<string, AgentTool>();
      for (const tool of activeTools) activeByName.set(tool.name, tool);
      const reg = boundRegistries.get(searchRecords);

      return runCodemode({
        code,
        ...(rawTimeout !== undefined ? { timeoutMs: rawTimeout } : {}),
        maxOutputBytes,
        ctx: { ...ctx, getTaint: () => resolveScope(ctx) },
        scratchpad,
        resolveTool: (name) => activeByName.get(name) ?? reg?.get(name) ?? builtinTools.find((t) => t.name === name),
        isToolAllowed: (tool) => activeByName.has(tool.name),
      });
    },
  };

  const sandboxExec: AgentTool = {
    name: "sandbox_exec",
    description: "Run sh, js, or py code inside the job's persistent `/workspace` cloud sandbox.",
    requiresSandbox: true,
    parameters: {
      type: "object",
      required: ["language", "code"],
      properties: {
        language: { type: "string", enum: ["sh", "js", "py"], description: "Script runtime language." },
        code: { type: "string", description: "Source code to run inside the sandbox." },
        cwd: { type: "string", description: "Optional working directory inside `/workspace` (defaults to `/workspace`)." },
        allowNet: { type: "boolean", description: "Optional network request flag (forced false when session is tainted)." },
      },
    },
    needsApproval: sandboxNeedsApproval,
    async execute(input, ctx) {
      const backend = opts.getSandbox();
      if (!backend) throw new Error("sandbox backend is not configured");
      const rawLang = typeof input.language === "string" ? input.language.trim() : "sh";
      const language: SandboxLanguage = rawLang === "js" || rawLang === "py" || rawLang === "sh" ? rawLang : "sh";
      const code = typeof input.code === "string" ? input.code : "";
      if (!code.trim()) throw new Error("sandbox_exec requires non-empty code");
      const resolvedCwd = input.cwd !== undefined ? resolveWorkspacePath(input.cwd, true).absPath : "/workspace";
      const timeoutMs = readLive(opts.sandboxTimeoutMs);
      const maxOutputBytes = opts.sandboxMaxOutputBytes ? readLive(opts.sandboxMaxOutputBytes) : undefined;
      const tainted = resolveScope(ctx).kind === "readers";
      const allowNet = tainted ? false : typeof input.allowNet === "boolean" ? input.allowNet : undefined;
      const passEnv: Record<string, string> = {};
      if (ctx.holder && ctx.cap) {
        passEnv.POL_PASS_FILE = "/workspace/.pol/pass.json";
        passEnv.POL_AGENT_DID = ctx.holder;
        passEnv.POL_CAP_CID = ctx.cap;
        passEnv.POL_CITY_DID = ctx.city;
        if (ctx.citySite) passEnv.POL_CITY_URL = ctx.citySite;
      }
      return backend.exec({
        code,
        language,
        timeoutMs,
        ...(maxOutputBytes !== undefined ? { maxOutputBytes } : {}),
        signal: ctx.signal,
        sessionId: ctx.jobId,
        cwd: resolvedCwd,
        ...(Object.keys(passEnv).length > 0 ? { env: passEnv } : {}),
        ...(allowNet !== undefined ? { allowNet } : {}),
      });
    },
  };

  const readFileTool: AgentTool = {
    name: "read_file",
    description: "Read a UTF-8 file from the job's `/workspace` sandbox with optional 1-based line offset and limit.",
    requiresSandbox: true,
    parameters: {
      type: "object",
      required: ["path"],
      properties: {
        path: { type: "string", description: "File path relative to `/workspace`." },
        offset: { type: "integer", description: "Optional 1-based start line (default 1)." },
        limit: { type: "integer", description: "Optional maximum number of lines to return (default 500)." },
      },
    },
    needsApproval: sandboxNeedsApproval,
    async execute(input, ctx) {
      const { relPath, absPath } = resolveWorkspacePath(input.path, false);
      const rawOffset = typeof input.offset === "number" && Number.isFinite(input.offset) ? Math.trunc(input.offset) : 1;
      const offset = Math.max(1, rawOffset);
      const rawLimit = typeof input.limit === "number" && Number.isFinite(input.limit) ? Math.trunc(input.limit) : 500;
      const limit = Math.max(1, Math.min(5_000, rawLimit));
      const maxBytes = opts.sandboxMaxOutputBytes ? readLive(opts.sandboxMaxOutputBytes) : 64_000;

      return runWorkspaceJs(
        ctx,
        { relPath, absPath, offset, limit, maxBytes },
        `
        const real = resolveExisting(args.relPath);
        const st = fs.statSync(real);
        if (!st.isFile()) throw new Error(args.absPath + " is not a regular file");
        const raw = fs.readFileSync(real, "utf8");
        const allLines = raw.length === 0 ? [] : raw.split(/\\r?\\n/);
        const totalLines = allLines.length;
        const startIdx = Math.min(totalLines, args.offset - 1);
        const slice = allLines.slice(startIdx, startIdx + args.limit);
        let content = slice.join("\\n");
        let truncated = startIdx + slice.length < totalLines;
        if (Buffer.byteLength(content, "utf8") > args.maxBytes) {
          content = Buffer.from(content, "utf8").subarray(0, args.maxBytes).toString("utf8");
          truncated = true;
        }
        const startLine = totalLines === 0 ? 0 : startIdx + 1;
        const endLine = totalLines === 0 || slice.length === 0 ? 0 : startIdx + slice.length;
        process.stdout.write(JSON.stringify({ path: args.absPath, content, totalLines, startLine, endLine, truncated }));
        `,
      );
    },
  };

  const writeFileTool: AgentTool = {
    name: "write_file",
    description: "Write UTF-8 text content to a file under `/workspace`, creating parent directories automatically.",
    requiresSandbox: true,
    parameters: {
      type: "object",
      required: ["path", "content"],
      properties: {
        path: { type: "string", description: "Target file path relative to `/workspace`." },
        content: { type: "string", description: "UTF-8 file contents to write." },
      },
    },
    needsApproval: sandboxNeedsApproval,
    async execute(input, ctx) {
      const { relPath, absPath } = resolveWorkspacePath(input.path, false);
      if (typeof input.content !== "string") {
        throw new Error("write_file requires string content");
      }
      return runWorkspaceJs(
        ctx,
        { relPath, absPath, content: input.content },
        `
        const full = resolveForWrite(args.relPath);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        const parentReal = fs.realpathSync(path.dirname(full));
        ensureInsideRoot(parentReal);
        const target = path.join(parentReal, path.basename(full));
        ensureInsideRoot(target);
        fs.writeFileSync(target, args.content, "utf8");
        const bytesWritten = Buffer.byteLength(args.content, "utf8");
        const lines = args.content.length === 0 ? 0 : args.content.split(/\\r?\\n/).length;
        process.stdout.write(JSON.stringify({ path: args.absPath, bytesWritten, lines }));
        `,
      );
    },
  };

  const editFileTool: AgentTool = {
    name: "edit_file",
    description: "Replace an exact target string in a `/workspace` file (must match uniquely unless `replaceAll` is true).",
    requiresSandbox: true,
    parameters: {
      type: "object",
      required: ["path", "target", "replacement"],
      properties: {
        path: { type: "string", description: "File path relative to `/workspace`." },
        target: { type: "string", description: "Exact string to find in the file." },
        replacement: { type: "string", description: "Replacement string." },
        replaceAll: { type: "boolean", description: "Replace every occurrence instead of requiring a single unique match." },
      },
    },
    needsApproval: sandboxNeedsApproval,
    async execute(input, ctx) {
      const { relPath, absPath } = resolveWorkspacePath(input.path, false);
      const target = typeof input.target === "string" ? input.target : "";
      if (target.length === 0) throw new Error("edit_file requires a non-empty target string");
      if (typeof input.replacement !== "string") throw new Error("edit_file requires a string replacement");
      const replaceAll = input.replaceAll === true;

      return runWorkspaceJs(
        ctx,
        { relPath, absPath, target, replacement: input.replacement, replaceAll },
        `
        const real = resolveExisting(args.relPath);
        const st = fs.statSync(real);
        if (!st.isFile()) throw new Error(args.absPath + " is not a regular file");
        const original = fs.readFileSync(real, "utf8");
        let count = 0;
        let searchFrom = 0;
        let firstIdx = -1;
        while (true) {
          const idx = original.indexOf(args.target, searchFrom);
          if (idx === -1) break;
          if (firstIdx === -1) firstIdx = idx;
          count++;
          searchFrom = idx + args.target.length;
        }
        if (count === 0) {
          throw new Error("target string not found in " + args.absPath);
        }
        if (count > 1 && !args.replaceAll) {
          throw new Error("target string matched " + count + " times in " + args.absPath + "; set replaceAll to true or add context");
        }
        const updated = args.replaceAll
          ? original.split(args.target).join(args.replacement)
          : original.replace(args.target, () => args.replacement);
        fs.writeFileSync(real, updated, "utf8");
        const firstChangedLine = original.slice(0, firstIdx).split(/\\r?\\n/).length;
        const linesBefore = original.length === 0 ? 0 : original.split(/\\r?\\n/).length;
        const linesAfter = updated.length === 0 ? 0 : updated.split(/\\r?\\n/).length;
        process.stdout.write(
          JSON.stringify({
            path: args.absPath,
            replacements: args.replaceAll ? count : 1,
            firstChangedLine,
            linesBefore,
            linesAfter,
            lineDelta: linesAfter - linesBefore,
          }),
        );
        `,
      );
    },
  };

  const lsTool: AgentTool = {
    name: "ls",
    description: "List directory entries inside the job's `/workspace` sandbox.",
    requiresSandbox: true,
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Directory path relative to `/workspace` (defaults to `.`)." },
      },
    },
    needsApproval: sandboxNeedsApproval,
    async execute(input, ctx) {
      const { relPath, absPath } = resolveWorkspacePath(input.path ?? ".", true);
      return runWorkspaceJs(
        ctx,
        { relPath, absPath },
        `
        const real = resolveExisting(args.relPath);
        const st = fs.statSync(real);
        if (!st.isDirectory()) throw new Error(args.absPath + " is not a directory");
        const entries = fs
          .readdirSync(real, { withFileTypes: true })
          .filter((d) => !isInternalTempFile(d.name))
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((d) => ({
            name: d.name,
            kind: d.isDirectory() ? "directory" : d.isSymbolicLink() ? "symlink" : "file",
          }));
        process.stdout.write(JSON.stringify({ path: args.absPath, entries }));
        `,
      );
    },
  };

  const findTool: AgentTool = {
    name: "find",
    description: "Search file paths under `/workspace` matching a glob or substring pattern (skips `.git` and `node_modules`).",
    requiresSandbox: true,
    parameters: {
      type: "object",
      required: ["pattern"],
      properties: {
        pattern: { type: "string", description: "Glob (such as `*.ts` or `src/**/*.json`) or case-insensitive path substring." },
        path: { type: "string", description: "Optional base directory relative to `/workspace` (defaults to `.`)." },
        limit: { type: "integer", description: "Maximum matching file paths to return (1 to 500, default 100)." },
      },
    },
    needsApproval: sandboxNeedsApproval,
    async execute(input, ctx) {
      const pattern = typeof input.pattern === "string" ? input.pattern.trim() : "";
      if (!pattern) throw new Error("find requires a non-empty pattern");
      const { relPath, absPath } = resolveWorkspacePath(input.path ?? ".", true);
      const rawLimit = typeof input.limit === "number" && Number.isFinite(input.limit) ? Math.trunc(input.limit) : 100;
      const limit = Math.max(1, Math.min(500, rawLimit));

      return runWorkspaceJs(
        ctx,
        { relPath, absPath, pattern, limit },
        `
        const startReal = resolveExisting(args.relPath);
        const all = walkFiles(startReal);
        const isGlob = /[*?{]/.test(args.pattern);
        const needle = args.pattern.toLowerCase();
        const matched = [];
        for (const item of all) {
          const ok = isGlob ? matchesGlob(item.rel, args.pattern) : item.rel.toLowerCase().includes(needle);
          if (ok) matched.push(item.rel);
        }
        const truncated = matched.length > args.limit;
        const files = matched.slice(0, args.limit);
        process.stdout.write(JSON.stringify({ path: args.absPath, files, count: files.length, truncated }));
        `,
      );
    },
  };

  const grepTool: AgentTool = {
    name: "grep",
    description: "Search file contents under `/workspace` by regular expression or literal string.",
    requiresSandbox: true,
    parameters: {
      type: "object",
      required: ["pattern"],
      properties: {
        pattern: { type: "string", description: "Regular expression or literal string to search for." },
        path: { type: "string", description: "Optional file or directory relative to `/workspace` (defaults to `.`)." },
        glob: { type: "string", description: "Optional filename glob filter (for example `*.ts`)." },
        literal: { type: "boolean", description: "Treat `pattern` as a literal string rather than a regular expression." },
        ignoreCase: { type: "boolean", description: "Match case-insensitively." },
        context: { type: "integer", description: "Optional number of surrounding context lines (0 to 10, default 0)." },
        limit: { type: "integer", description: "Maximum line matches to return (1 to 500, default 100)." },
      },
    },
    needsApproval: sandboxNeedsApproval,
    async execute(input, ctx) {
      const pattern = typeof input.pattern === "string" ? input.pattern : "";
      if (!pattern) throw new Error("grep requires a non-empty pattern");
      const { relPath, absPath } = resolveWorkspacePath(input.path ?? ".", true);
      const glob = typeof input.glob === "string" && input.glob.trim() !== "" ? input.glob.trim() : undefined;
      const literal = input.literal === true;
      const ignoreCase = input.ignoreCase === true;
      const rawContext = typeof input.context === "number" && Number.isFinite(input.context) ? Math.trunc(input.context) : 0;
      const context = Math.max(0, Math.min(10, rawContext));
      const rawLimit = typeof input.limit === "number" && Number.isFinite(input.limit) ? Math.trunc(input.limit) : 100;
      const limit = Math.max(1, Math.min(500, rawLimit));

      if (!literal) {
        try {
          new RegExp(pattern, ignoreCase ? "i" : "");
        } catch (err) {
          throw new Error(`invalid grep regex: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      return runWorkspaceJs(
        ctx,
        { relPath, absPath, pattern, glob, literal, ignoreCase, context, limit },
        `
        const startReal = resolveExisting(args.relPath);
        const escaped = args.literal ? args.pattern.replace(/[.*+?^\${}()|[\\]\\\\]/g, "\\\\$&") : args.pattern;
        const rx = new RegExp(escaped, args.ignoreCase ? "i" : "");
        const files = walkFiles(startReal);
        const matches = [];
        let truncated = false;
        for (const item of files) {
          if (args.glob && !matchesGlob(item.rel, args.glob)) continue;
          let buf;
          try {
            buf = fs.readFileSync(item.real);
          } catch {
            continue;
          }
          const sample = buf.subarray(0, Math.min(buf.length, 4096));
          if (sample.includes(0)) continue;
          const lines = buf.toString("utf8").split(/\\r?\\n/);
          for (let i = 0; i < lines.length; i++) {
            if (!rx.test(lines[i])) continue;
            if (matches.length >= args.limit) {
              truncated = true;
              break;
            }
            const hit = {
              file: item.rel,
              line: i + 1,
              text: lines[i].slice(0, 1000),
            };
            if (args.context > 0) {
              hit.before = lines.slice(Math.max(0, i - args.context), i).map((l) => l.slice(0, 500));
              hit.after = lines.slice(i + 1, Math.min(lines.length, i + 1 + args.context)).map((l) => l.slice(0, 500));
            }
            matches.push(hit);
          }
          if (truncated) break;
        }
        process.stdout.write(JSON.stringify({ matches, count: matches.length, truncated }));
        `,
      );
    },
  };

  const memorySaveTool: AgentTool = {
    name: "memory_save",
    description: "Save or update a transparent persistent memory entry for the active bot (.pol/MEMORY.md).",
    requiresBot: true,
    parameters: {
      type: "object",
      required: ["topic", "text"],
      properties: {
        topic: { type: "string", description: "Short topic category for this memory entry." },
        text: { type: "string", description: "Durable user preference, standing rule, or project fact." },
        id: { type: "string", description: "Optional existing memory entry identifier to update." },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      const bot = ctx.bot?.trim();
      if (!bot) throw new Error("memory_save requires an active persistent bot session");
      const store = ctx.store ?? opts.store;
      if (!store) throw new Error("agent store is not configured");
      const topic = typeof input.topic === "string" && input.topic.trim() !== "" ? input.topic.trim() : "general";
      const text = typeof input.text === "string" ? input.text.trim() : "";
      if (!text) throw new Error("memory_save requires non-empty text");
      const id = typeof input.id === "string" && input.id.trim() !== "" ? input.id.trim() : undefined;
      const taintedFlag = resolveScope(ctx).kind === "readers";
      const saved = store.saveMemory({
        city: ctx.city,
        owner: ctx.owner ?? ctx.asker,
        bot,
        ...(id ? { id } : {}),
        topic,
        text,
        tainted: taintedFlag,
        now: readNow(ctx),
      });
      if (ctx.onMemoryChanged) {
        await ctx.onMemoryChanged();
      }
      return {
        ok: true,
        memory: {
          id: saved.id,
          bot: saved.bot,
          topic: saved.topic,
          text: saved.text,
          tainted: saved.tainted,
          updatedAt: saved.updatedAt,
        },
      };
    },
  };

  const memoryRemoveTool: AgentTool = {
    name: "memory_remove",
    description: "Delete a persistent memory entry by identifier from the active bot.",
    requiresBot: true,
    parameters: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string", description: "Memory entry identifier to remove." },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      const bot = ctx.bot?.trim();
      if (!bot) throw new Error("memory_remove requires an active persistent bot session");
      const store = ctx.store ?? opts.store;
      if (!store) throw new Error("agent store is not configured");
      const id = typeof input.id === "string" ? input.id.trim() : "";
      if (!id) throw new Error("memory_remove requires a non-empty id");
      const deleted = store.deleteMemory(ctx.city, ctx.owner ?? ctx.asker, bot, id);
      if (deleted && ctx.onMemoryChanged) {
        await ctx.onMemoryChanged();
      }
      return { ok: true, id, deleted };
    },
  };

  const VALID_ROUTINE_EVENTS = new Set(["ev/event", "arc/item", "bulletin/notice", "tape/take", "tape/reel", "post/page"]);

  const isValidRoutineScheduleString = (raw: string): boolean => {
    if (/^once:(\d+)$/.test(raw)) {
      const ms = Number(raw.slice(5));
      return Number.isSafeInteger(ms) && ms > 0;
    }
    if (/^daily:([01]?\d|2[0-3]):([0-5]\d)$/.test(raw)) return true;
    if (/^weekdays:([01]?\d|2[0-3]):([0-5]\d)$/.test(raw)) return true;
    if (/^weekly:([0-6]):([01]?\d|2[0-3]):([0-5]\d)$/.test(raw)) return true;
    return false;
  };

  const skillSaveTool: AgentTool = {
    name: "skill_save",
    description:
      "Crystallize a workflow taught or refined in conversation into a named reusable Skill card stored in persistent bot memory (.pol/MEMORY.md).",
    requiresBot: true,
    parameters: {
      type: "object",
      required: ["name", "summary", "steps"],
      properties: {
        name: { type: "string", description: "Short, clear Skill name (for example `Weekly Venue Conflict Brief`)." },
        summary: { type: "string", description: "One-line summary of what this Skill produces." },
        steps: {
          type: "array",
          items: { type: "string" },
          description: "Ordered list of 2 to 8 concrete workflow rules or steps.",
        },
        id: { type: "string", description: "Optional existing Skill memory identifier to update." },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      const bot = ctx.bot?.trim();
      if (!bot) throw new Error("skill_save requires an active persistent bot session");
      const store = ctx.store ?? opts.store;
      if (!store) throw new Error("agent store is not configured");
      const name = typeof input.name === "string" ? input.name.trim().slice(0, 80) : "";
      if (!name) throw new Error("skill_save requires a non-empty name");
      const summary = typeof input.summary === "string" ? input.summary.trim().slice(0, 240) : "";
      if (!summary) throw new Error("skill_save requires a non-empty summary");
      const rawSteps = asArray(input.steps) ?? [];
      const steps = rawSteps
        .filter((s): s is string => typeof s === "string" && s.trim() !== "")
        .map((s) => s.trim().slice(0, 240))
        .slice(0, 8);
      if (steps.length === 0) throw new Error("skill_save requires at least one step");
      const id = typeof input.id === "string" && input.id.trim() !== "" ? input.id.trim() : undefined;
      const taintedFlag = resolveScope(ctx).kind === "readers";
      const serializedText = `${summary} | ${steps.map((s, idx) => `${idx + 1}. ${s}`).join(" · ")}`;
      const saved = store.saveMemory({
        city: ctx.city,
        owner: ctx.owner ?? ctx.asker,
        bot,
        ...(id ? { id } : {}),
        topic: `Skill: ${name}`,
        text: serializedText,
        tainted: taintedFlag,
        now: readNow(ctx),
      });
      if (ctx.onMemoryChanged) {
        await ctx.onMemoryChanged();
      }
      return {
        ok: true,
        widget: "skill",
        skill: {
          id: saved.id,
          bot: saved.bot,
          name,
          summary,
          steps,
          tainted: saved.tainted,
          updatedAt: saved.updatedAt,
        },
      };
    },
  };

  const routineSaveTool: AgentTool = {
    name: "routine_save",
    description:
      "Create, schedule, or toggle an automated Routine for the active bot directly from conversation (renders an inline Routine switch card).",
    requiresBot: true,
    parameters: {
      type: "object",
      required: ["name", "prompt"],
      properties: {
        name: { type: "string", description: "Concise Routine title shown on the switch card." },
        prompt: { type: "string", description: "Self-contained workflow instruction the bot runs when triggered." },
        schedule: {
          type: "string",
          description: "Time schedule matching `daily:HH:MM`, `weekdays:HH:MM`, `weekly:<0-6>:HH:MM`, or `once:<epochMs>`.",
        },
        eventType: {
          type: "string",
          enum: [...VALID_ROUTINE_EVENTS],
          description: "City record event trigger instead of a clock schedule.",
        },
        timezone: { type: "string", description: "Optional IANA timezone (defaults to `UTC`)." },
        enabled: { type: "boolean", description: "Whether the Routine is active (defaults to true)." },
        id: { type: "string", description: "Optional existing Routine identifier to update or toggle." },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      const bot = ctx.bot?.trim();
      if (!bot) throw new Error("routine_save requires an active persistent bot session");
      const store = ctx.store ?? opts.store;
      if (!store) throw new Error("agent store is not configured");
      const name = typeof input.name === "string" ? input.name.trim().slice(0, 120) : "";
      if (!name) throw new Error("routine_save requires a non-empty name");
      const prompt = typeof input.prompt === "string" ? input.prompt.trim().slice(0, 4000) : "";
      if (!prompt) throw new Error("routine_save requires a non-empty prompt");
      const rawEvent = typeof input.eventType === "string" && input.eventType.trim() !== "" ? input.eventType.trim() : undefined;
      const rawSchedule = typeof input.schedule === "string" && input.schedule.trim() !== "" ? input.schedule.trim() : undefined;
      if (rawEvent !== undefined && !VALID_ROUTINE_EVENTS.has(rawEvent)) {
        throw new Error(`eventType must be one of ${[...VALID_ROUTINE_EVENTS].join(", ")}`);
      }
      const schedule = rawEvent === undefined ? (rawSchedule ?? "daily:08:00") : undefined;
      if (schedule !== undefined && !isValidRoutineScheduleString(schedule)) {
        throw new Error("schedule must match daily:HH:MM, weekdays:HH:MM, weekly:<0-6>:HH:MM, or once:<epochMs>");
      }
      const rawTz = typeof input.timezone === "string" && input.timezone.trim() !== "" ? input.timezone.trim() : "UTC";
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: rawTz }).format(new Date(0));
      } catch {
        throw new Error(`invalid timezone ${rawTz}`);
      }
      const id = typeof input.id === "string" && input.id.trim() !== "" ? input.id.trim() : undefined;
      const enabled = input.enabled !== false;
      const saved = store.saveRoutine({
        ...(id ? { id } : {}),
        city: ctx.city,
        owner: ctx.owner ?? ctx.asker,
        asker: ctx.asker,
        bot,
        role: ctx.role ?? "general",
        name,
        prompt,
        enabled,
        triggerKind: rawEvent ? "event" : "schedule",
        ...(schedule ? { schedule, timezone: rawTz } : {}),
        ...(rawEvent ? { eventType: rawEvent } : {}),
        ...(ctx.allowedPlugins !== undefined ? { plugins: [...ctx.allowedPlugins] } : {}),
        now: readNow(ctx),
      });
      return {
        ok: true,
        widget: "routine",
        routine: {
          id: saved.id,
          bot: saved.bot,
          owner: saved.owner,
          role: saved.role,
          name: saved.name,
          prompt: saved.prompt,
          enabled: saved.enabled,
          triggerKind: saved.triggerKind,
          ...(saved.schedule !== undefined ? { schedule: saved.schedule } : {}),
          ...(saved.timezone !== undefined ? { timezone: saved.timezone } : {}),
          ...(saved.eventType !== undefined ? { eventType: saved.eventType } : {}),
          createdAt: saved.createdAt,
          updatedAt: saved.updatedAt,
        },
      };
    },
  };

  const handoffToBotTool: AgentTool = {
    name: "handoff_to_bot",
    description:
      "Hand off context, reader taint, and optional /workspace files to another specialist persistent bot owned by the same principal.",
    requiresBot: true,
    parameters: {
      type: "object",
      required: ["toBot", "summary", "ask"],
      properties: {
        toBot: { type: "string", description: "Destination persistent bot identifier." },
        toRole: { type: "string", description: "Optional specialist role: general, editor, curator, or clerk." },
        summary: { type: "string", description: "Concise handoff summary of findings so far." },
        ask: { type: "string", description: "Specific task instruction for the destination bot." },
        includeWorkspace: { type: "boolean", description: "Forward the current /workspace archive to the destination bot." },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      const fromBot = ctx.bot?.trim();
      if (!fromBot) throw new Error("handoff_to_bot requires an active persistent bot session");
      if (typeof input.owner === "string" && input.owner.trim() !== "" && input.owner.trim() !== (ctx.owner ?? ctx.asker)) {
        throw new Error("cannot hand off across different owners");
      }
      const toBot = typeof input.toBot === "string" ? input.toBot.trim() : "";
      if (!toBot) throw new Error("handoff_to_bot requires a non-empty toBot");
      const summary = typeof input.summary === "string" ? input.summary.trim() : "";
      if (!summary) throw new Error("handoff_to_bot requires a non-empty summary");
      const ask = typeof input.ask === "string" ? input.ask.trim() : "";
      if (!ask) throw new Error("handoff_to_bot requires a non-empty ask");
      const toRole = typeof input.toRole === "string" && input.toRole.trim() !== "" ? input.toRole.trim() : undefined;
      const includeWorkspace = input.includeWorkspace === true;
      const req: HandoffToolRequest = {
        toBot,
        ...(toRole ? { toRole } : {}),
        summary,
        ask,
        includeWorkspace,
      };
      if (ctx.onHandoff) {
        const res = await ctx.onHandoff(req);
        return { ok: true, ...res };
      }
      if (opts.onHandoff) {
        const res = await opts.onHandoff(req, ctx);
        return { ok: true, ...res };
      }
      throw new Error("bot handoff handler is not configured");
    },
  };

  const webSearchTool: AgentTool = {
    name: "web_search",
    description: "Search the public web and return ranked source citations for grounding facts with inline [1] references.",
    parameters: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string", description: "Public web search query." },
        maxResults: { type: "integer", description: "Optional maximum results to return (1 to 8, default 5)." },
      },
    },
    needsApproval: false,
    destination: "public",
    async execute(input, ctx) {
      assertCanFlowTo(resolveScope(ctx), "public");
      const query = typeof input.query === "string" ? input.query.trim() : "";
      if (!query) throw new Error("web_search requires a non-empty query");
      const maxResults =
        typeof input.maxResults === "number" && Number.isFinite(input.maxResults) ? Math.trunc(input.maxResults) : undefined;
      consumeWebCallBudget(ctx);
      const searchFn = ctx.searchWeb ?? opts.searchWeb;
      let response: PublicWebSearchResponse;
      if (searchFn) {
        response = await searchFn(query, maxResults !== undefined ? { maxResults } : undefined);
      } else {
        const activeHub = ctx.hub ?? opts.hub;
        if (!activeHub) {
          throw new SvcFailure("busy", "no web search provider key is configured for this city");
        }
        response = await searchPublicWeb(activeHub, query, maxResults !== undefined ? { maxResults } : undefined);
      }
      return {
        provider: response.provider,
        citations: response.results.map((r, i) => ({
          index: i + 1,
          title: r.title,
          url: r.url,
          site: r.site,
          snippet: r.snippet,
        })),
      };
    },
  };

  const webFetchTool: AgentTool = {
    name: "web_fetch",
    description: "Fetch a public http or https web page and extract readable text metadata and a structured citation.",
    parameters: {
      type: "object",
      required: ["url"],
      properties: {
        url: { type: "string", description: "Public http or https URL to read." },
        maxChars: { type: "integer", description: "Optional maximum extracted body characters (default 20000)." },
      },
    },
    needsApproval: false,
    destination: "public",
    async execute(input, ctx) {
      assertCanFlowTo(resolveScope(ctx), "public");
      const url = typeof input.url === "string" ? input.url.trim() : "";
      if (!url) throw new Error("web_fetch requires a non-empty url");
      const maxChars =
        typeof input.maxChars === "number" && Number.isFinite(input.maxChars) ? Math.max(1, Math.trunc(input.maxChars)) : undefined;
      consumeWebCallBudget(ctx);
      const readFn = ctx.readWebPage ?? opts.readWebPage;
      const page = readFn
        ? await readFn(url, maxChars !== undefined ? { maxChars } : undefined)
        : await readPublicWebPage(url, maxChars !== undefined ? { maxChars } : undefined);
      return {
        url: page.url,
        title: page.title,
        site: page.site,
        desc: page.desc,
        text: page.text,
        citation: {
          title: page.title || page.site || page.url,
          url: page.url,
          site: page.site,
          snippet: page.desc,
        },
      };
    },
  };

  const readStagedOrWorkspaceFile = async (ctx: ToolRunContext, rawPath: string): Promise<Uint8Array> => {
    const activeAttachments = ctx.attachments ?? attachments;
    const direct = activeAttachments.readFile(ctx.jobId, rawPath);
    if (direct) return direct;
    const includeSandbox = ctx.includeSandbox ?? opts.getSandbox() !== undefined;
    if (includeSandbox && opts.getSandbox()) {
      const { relPath, absPath } = resolveWorkspacePath(rawPath, false);
      const readOut = asObject(
        await runWorkspaceJs(
          ctx,
          { relPath, absPath, maxBytes: 48 * 1024 * 1024 },
          `
          const real = resolveExisting(args.relPath);
          const st = fs.statSync(real);
          if (!st.isFile()) throw new Error(args.absPath + " is not a regular file");
          if (st.size > args.maxBytes) throw new Error(args.absPath + " exceeds maximum file size");
          const buf = fs.readFileSync(real);
          process.stdout.write(JSON.stringify({ b64: buf.toString("base64") }));
          `,
          64 * 1024 * 1024,
        ),
      );
      if (typeof readOut?.b64 === "string") {
        return new Uint8Array(Buffer.from(readOut.b64, "base64"));
      }
    }
    throw new Error(`staged attachment "${rawPath}" not found`);
  };

  const inspectDeckTool: AgentTool = {
    name: "inspect_deck",
    description:
      "Parse a `.pptx` or `.pdf` presentation from staged attachments (`path`) or a host blob (`cid`), extract slide order, titles, bullets, speaker notes, and embedded images, and mint crisp 16:9 `slideCid` visual blobs on the host without requiring a sandbox VM.",
    requiresSandbox: false,
    needsApproval: false,
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Staged attachment path such as `/workspace/inputs/talk.pptx` or `inputs/talk.pdf`." },
        cid: { type: "string", description: "Host blob CID of a `.pptx` or `.pdf` presentation." },
        title: { type: "string", description: "Optional presentation title override." },
      },
    },
    async execute(input, ctx) {
      const pathArg = typeof input.path === "string" && input.path.trim() !== "" ? input.path.trim() : undefined;
      const cidArg = typeof input.cid === "string" && input.cid.trim() !== "" ? input.cid.trim() : undefined;
      const titleArg = typeof input.title === "string" && input.title.trim() !== "" ? input.title.trim() : undefined;
      let bytes: Uint8Array | undefined;
      if (pathArg) {
        bytes = await readStagedOrWorkspaceFile(ctx, pathArg);
      } else if (cidArg) {
        bytes = readAuthorizedHostBlob(ctx, cidArg);
        if (!bytes) throw new SvcFailure("none", `deck blob ${cidArg} is not held by this host`);
      } else {
        throw new Error("inspect_deck requires path or cid");
      }
      return inspectDeckFile({
        bytes,
        ...(pathArg ? { fileName: pathArg } : {}),
        ...(titleArg ? { title: titleArg } : {}),
        keepBlob: (blobBytes, mime) => storeBlob(ctx, blobBytes, mime),
      });
    },
  };

  const transcribeAudioTool: AgentTool = {
    name: "transcribe_audio",
    description:
      "Transcribe an audio recording (`.m4a`, `.mp3`, `.wav`, `.webm`, `.ogg`, `.aac`, `.flac`) or parse subtitles/transcripts (`.srt`, `.vtt`, `.txt`, `.md`, `.json`) from staged attachments (`path`) or a host blob (`cid`) into timestamped speech segments.",
    requiresSandbox: false,
    needsApproval: false,
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Staged attachment path such as `/workspace/inputs/talk.m4a` or `inputs/captions.srt`." },
        cid: { type: "string", description: "Host blob CID of the audio recording or transcript file." },
        transcriptText: { type: "string", description: "Optional raw transcript or subtitle text to segment directly." },
        lang: { type: "string", description: "Optional primary language code hint (for example `en` or `zh`)." },
        mime: { type: "string", description: "Optional media MIME hint." },
      },
    },
    async execute(input, ctx) {
      const pathArg = typeof input.path === "string" && input.path.trim() !== "" ? input.path.trim() : undefined;
      const cidArg = typeof input.cid === "string" && input.cid.trim() !== "" ? input.cid.trim() : undefined;
      const textArg = typeof input.transcriptText === "string" && input.transcriptText.trim() !== "" ? input.transcriptText : undefined;
      const langArg = typeof input.lang === "string" && input.lang.trim() !== "" ? input.lang.trim() : undefined;
      const mimeArg = typeof input.mime === "string" && input.mime.trim() !== "" ? input.mime.trim() : undefined;
      const activeAttachments = ctx.attachments ?? attachments;
      if (pathArg && !activeAttachments.readFile(ctx.jobId, pathArg)) {
        const fallbackBytes = await readStagedOrWorkspaceFile(ctx, pathArg);
        const { relPath } = resolveWorkspacePath(pathArg, false);
        activeAttachments.stageFiles(ctx.jobId, [{ path: relPath, bytes: fallbackBytes }]);
      }
      const res = await transcribeHostAudio({
        jobId: ctx.jobId,
        ...(pathArg ? { path: pathArg } : {}),
        ...(cidArg ? { cid: cidArg } : {}),
        ...(textArg ? { transcriptText: textArg } : {}),
        ...(langArg ? { lang: langArg } : {}),
        ...(mimeArg ? { mime: mimeArg } : {}),
        attachments: activeAttachments,
        readBlob: (c) => readAuthorizedHostBlob(ctx, c),
        ...((ctx.transcribeAudio ?? opts.transcribeAudio) ? { transcribeAudio: ctx.transcribeAudio ?? opts.transcribeAudio } : {}),
        ...((ctx.hub ?? opts.hub) ? { hub: ctx.hub ?? opts.hub } : {}),
        signal: ctx.signal,
      });
      return {
        source: res.source,
        ...(res.model ? { model: res.model } : {}),
        durationMs: res.durationMs,
        segmentCount: res.segments.length,
        text: res.text,
        segments: res.segments,
      };
    },
  };

  const synthesizeDeckArticleTool: AgentTool = {
    name: "synthesize_deck_article",
    description:
      "Run the complete server-host Illustrated Deck + Audio synthesis pipeline: extract `.pptx`/`.pdf` slides and mint 16:9 `slideCid` visuals, transcribe the recording or subtitles, align speech timestamps to slide flips (`flips`), build `arcArticle` sections, and register a polished publishable `post_article` deliverable.",
    requiresSandbox: false,
    needsApproval: false,
    destination: (input) => (input.deliver === false ? undefined : "public"),
    parameters: {
      type: "object",
      properties: {
        deckPath: { type: "string", description: "Staged `.pptx` or `.pdf` path such as `/workspace/inputs/slides.pptx`." },
        deckCid: { type: "string", description: "Host blob CID of a `.pptx` or `.pdf` deck." },
        audioPath: { type: "string", description: "Staged audio or subtitle path such as `/workspace/inputs/talk.m4a`." },
        audioCid: { type: "string", description: "Host blob CID of an audio recording or transcript." },
        transcriptPath: {
          type: "string",
          description: "Optional staged subtitle/transcript path (`.srt`, `.vtt`, `.txt`, `.md`, `.json`).",
        },
        transcriptText: { type: "string", description: "Optional inline transcript or subtitle text." },
        title: { type: "string", description: "Optional editorial article title override." },
        direction: { type: "string", description: "Editorial angle, audience focus, or tone chosen with the owner." },
        instructions: { type: "string", description: "Additional structural or formatting instructions from the dialogue." },
        lang: { type: "string", description: "Optional language hint (for example `en` or `zh-Hans`)." },
        deliver: { type: "boolean", description: "Whether to register the synthesized `post_article` deliverable (defaults to true)." },
        maxSlideImages: { type: "integer", description: "Maximum slide visual blocks to interleave into the article (1 to 24)." },
      },
    },
    async execute(input, ctx) {
      const deliver = input.deliver !== false;
      if (deliver) {
        assertCanFlowTo(resolveScope(ctx), "public");
      }
      const deckPath = typeof input.deckPath === "string" && input.deckPath.trim() !== "" ? input.deckPath.trim() : undefined;
      const deckCid = typeof input.deckCid === "string" && input.deckCid.trim() !== "" ? input.deckCid.trim() : undefined;
      const audioPath = typeof input.audioPath === "string" && input.audioPath.trim() !== "" ? input.audioPath.trim() : undefined;
      const audioCid = typeof input.audioCid === "string" && input.audioCid.trim() !== "" ? input.audioCid.trim() : undefined;
      const transcriptPath =
        typeof input.transcriptPath === "string" && input.transcriptPath.trim() !== "" ? input.transcriptPath.trim() : undefined;
      const transcriptText =
        typeof input.transcriptText === "string" && input.transcriptText.trim() !== "" ? input.transcriptText : undefined;
      const title = typeof input.title === "string" && input.title.trim() !== "" ? input.title.trim() : undefined;
      const direction = typeof input.direction === "string" && input.direction.trim() !== "" ? input.direction.trim() : undefined;
      const instructions =
        typeof input.instructions === "string" && input.instructions.trim() !== "" ? input.instructions.trim() : undefined;
      const lang = typeof input.lang === "string" && input.lang.trim() !== "" ? input.lang.trim() : undefined;
      const maxSlideImages =
        typeof input.maxSlideImages === "number" && Number.isFinite(input.maxSlideImages) ? Math.trunc(input.maxSlideImages) : undefined;

      const activeAttachments = ctx.attachments ?? attachments;
      for (const candidatePath of [deckPath, audioPath, transcriptPath]) {
        if (candidatePath && !activeAttachments.readFile(ctx.jobId, candidatePath)) {
          const fallbackBytes = await readStagedOrWorkspaceFile(ctx, candidatePath);
          const { relPath } = resolveWorkspacePath(candidatePath, false);
          activeAttachments.stageFiles(ctx.jobId, [{ path: relPath, bytes: fallbackBytes }]);
        }
      }

      const activeCallModel = ctx.callModel ?? opts.callModel;
      const activeTranscribe = ctx.transcribeAudio ?? opts.transcribeAudio;
      const activeHub = ctx.hub ?? opts.hub;

      return synthesizeDeckArticle({
        jobId: ctx.jobId,
        ...(deckPath ? { deckPath } : {}),
        ...(deckCid ? { deckCid } : {}),
        ...(audioPath ? { audioPath } : {}),
        ...(audioCid ? { audioCid } : {}),
        ...(transcriptPath ? { transcriptPath } : {}),
        ...(transcriptText ? { transcriptText } : {}),
        ...(title ? { title } : {}),
        ...(direction ? { direction } : {}),
        ...(instructions ? { instructions } : {}),
        ...(lang ? { lang } : {}),
        deliver,
        ...(maxSlideImages !== undefined ? { maxSlideImages } : {}),
        attachments: activeAttachments,
        readBlob: (c) => readAuthorizedHostBlob(ctx, c),
        keepBlob: (blobBytes, mime) => storeBlob(ctx, blobBytes, mime),
        ...(activeTranscribe ? { transcribeAudio: activeTranscribe } : {}),
        ...(activeHub ? { hub: activeHub } : {}),
        ...(activeCallModel ? { callModel: activeCallModel } : {}),
        onDeliverableAdded: async (deliverable) => {
          if (ctx.onDeliverableAdded) {
            await ctx.onDeliverableAdded(deliverable);
          } else if (opts.onDeliverableAdded) {
            await opts.onDeliverableAdded(ctx.jobId, deliverable);
          }
        },
        signal: ctx.signal,
        now: () => readNow(ctx),
      });
    },
  };

  const publishCityNoticeTool: AgentTool = {
    name: "publish_city_notice",
    description:
      "Publish a public notice/post record signed by the city key when this session holds a live city cap/grant pass allowing agent/publish-notice.",
    destination: "public",
    parameters: {
      type: "object",
      required: ["text"],
      properties: {
        title: { type: "string", description: "Optional notice title (max 80 chars)." },
        text: { type: "string", description: "Notice body text (max 4000 chars)." },
        pinned: { type: "boolean", description: "Whether to pin this notice." },
        key: { type: "string", description: "Optional record key." },
      },
    },
    async execute(input, ctx) {
      if (!opts.citySigner) {
        return { published: false, error: "city signer is not configured on this host" };
      }
      const check = verifyLivePassCall(opts.storage, ctx.city, ctx.holder, ctx.cap, "agent", "publish-notice", readNow(ctx));
      if (!check.active || !ctx.holder || !ctx.cap) {
        return { published: false, denied: true, error: check.reason ?? "city cap/grant pass denied agent/publish-notice" };
      }
      const text = typeof input.text === "string" ? input.text : "";
      const title = typeof input.title === "string" ? input.title : undefined;
      const pinned = input.pinned === true;
      const key = typeof input.key === "string" ? input.key : undefined;
      const built = buildNoticePublishRecord(
        {
          text,
          ...(title !== undefined ? { title } : {}),
          ...(pinned ? { pinned: true } : {}),
          ...(key !== undefined ? { key } : {}),
          ...(ctx.bot ? { bot: ctx.bot } : {}),
          job: ctx.jobId,
        },
        { agent: ctx.holder, cap: ctx.cap },
      );
      const written = await opts.citySigner.putRecord("notice/post", built.key, built.body);
      if ((written.stat !== "ok" && written.stat !== "have") || !written.cid) {
        return { published: false, error: `city host returned ${written.stat}` };
      }
      return {
        published: true,
        type: "notice/post",
        key: built.key,
        cid: written.cid.toString(),
        via: { agent: ctx.holder, cap: ctx.cap },
      };
    },
  };

  const publishCityArchiveTool: AgentTool = {
    name: "publish_city_archive",
    description:
      "Publish a public arc/item archive record signed by the city key when this session holds a live city cap/grant pass allowing agent/publish-archive.",
    destination: "public",
    parameters: {
      type: "object",
      required: ["title"],
      properties: {
        title: { type: "string", description: "Archive item title (max 120 chars)." },
        kind: { type: "string", enum: ["note", "link", "quote"], description: "Item kind (defaults to note)." },
        text: { type: "string", description: "Text body for note/quote items." },
        url: { type: "string", description: "URL for link items." },
        about: { type: "string", description: "Optional summary." },
        desc: { type: "string", description: "Optional short description." },
        tags: { type: "array", items: { type: "string" }, description: "Optional tags." },
        key: { type: "string", description: "Optional record key." },
      },
    },
    async execute(input, ctx) {
      if (!opts.citySigner) {
        return { published: false, error: "city signer is not configured on this host" };
      }
      const check = verifyLivePassCall(opts.storage, ctx.city, ctx.holder, ctx.cap, "agent", "publish-archive", readNow(ctx));
      if (!check.active || !ctx.holder || !ctx.cap) {
        return { published: false, denied: true, error: check.reason ?? "city cap/grant pass denied agent/publish-archive" };
      }
      const title = typeof input.title === "string" ? input.title : "";
      const kind = typeof input.kind === "string" ? input.kind : undefined;
      const text = typeof input.text === "string" ? input.text : undefined;
      const url = typeof input.url === "string" ? input.url : undefined;
      const about = typeof input.about === "string" ? input.about : undefined;
      const desc = typeof input.desc === "string" ? input.desc : undefined;
      const rawTags = asArray(input.tags);
      const tags = rawTags?.filter((item): item is string => typeof item === "string");
      const key = typeof input.key === "string" ? input.key : undefined;
      const built = buildArchivePublishRecord(
        {
          title,
          ...(kind !== undefined ? { kind } : {}),
          ...(text !== undefined ? { text } : {}),
          ...(url !== undefined ? { url } : {}),
          ...(about !== undefined ? { about } : {}),
          ...(desc !== undefined ? { desc } : {}),
          ...(tags !== undefined ? { tags } : {}),
          ...(key !== undefined ? { key } : {}),
          ...(ctx.bot ? { bot: ctx.bot } : {}),
          job: ctx.jobId,
        },
        { agent: ctx.holder, cap: ctx.cap },
      );
      const written = await opts.citySigner.putRecord("arc/item", built.key, built.body);
      if ((written.stat !== "ok" && written.stat !== "have") || !written.cid) {
        return { published: false, error: `city host returned ${written.stat}` };
      }
      return {
        published: true,
        type: "arc/item",
        key: built.key,
        cid: written.cid.toString(),
        via: { agent: ctx.holder, cap: ctx.cap },
      };
    },
  };

  builtinTools = [
    searchRecords,
    getRecord,
    queryPluginTool,
    listServices,
    webSearchTool,
    webFetchTool,
    toolSearch,
    updatePlan,
    askOwner,
    inspectDeckTool,
    transcribeAudioTool,
    synthesizeDeckArticleTool,
    drawIllustrationTool,
    deliverDraft,
    publishCityNoticeTool,
    publishCityArchiveTool,
    proposeActionsTool,
    proposeDraft,
    codemode,
    memorySaveTool,
    memoryRemoveTool,
    skillSaveTool,
    routineSaveTool,
    handoffToBotTool,
    sandboxExec,
    readFileTool,
    writeFileTool,
    editFileTool,
    lsTool,
    findTool,
    grepTool,
  ];

  for (const tool of builtinTools) {
    boundTaints.set(tool, taint);
    boundAttachmentStores.set(tool, attachments);
  }

  return builtinTools;
}

export class ToolRegistry {
  private readonly tools = new Map<string, AgentTool>();
  readonly taint: SessionTaintTracker;
  readonly attachments: HostAttachmentStore;

  constructor(initial: readonly AgentTool[] = [], taint?: SessionTaintTracker, attachments?: HostAttachmentStore) {
    let discovered = taint;
    let discoveredAttachments = attachments;
    for (const tool of initial) {
      if (!discovered) discovered = boundTaints.get(tool);
      if (!discoveredAttachments) discoveredAttachments = boundAttachmentStores.get(tool);
    }
    this.taint = discovered ?? new SessionTaintTracker();
    this.attachments = discoveredAttachments ?? new HostAttachmentStore();
    for (const tool of initial) {
      this.tools.set(tool.name, tool);
      boundRegistries.set(tool, this);
    }
  }

  register(tool: AgentTool): () => void {
    this.tools.set(tool.name, tool);
    boundRegistries.set(tool, this);
    return () => {
      if (this.tools.get(tool.name) === tool) this.tools.delete(tool.name);
    };
  }

  get(name: string): AgentTool | undefined {
    return this.tools.get(name);
  }

  list(includeSandbox: boolean, includeBot = false): AgentTool[] {
    const out: AgentTool[] = [];
    for (const tool of this.tools.values()) {
      if (!includeSandbox && (tool.requiresSandbox === true || tool.name === "sandbox_exec")) continue;
      if (!includeBot && tool.requiresBot === true) continue;
      out.push(tool);
    }
    return out;
  }
}
