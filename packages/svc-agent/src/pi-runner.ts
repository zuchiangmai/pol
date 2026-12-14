import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { BACKGROUND_CONTEXT, type Context, withAbortSignal } from "@earendil-works/chord/context";
import type { AssistantMessage, TextContent } from "@earendil-works/pi-ai";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import {
  AssistantEntry,
  type Conversation,
  type ConversationId,
  createRegistry,
  type Storage as DurableStorage,
  defineExtension,
  defineTask,
  defineTool,
  type EntryId,
  GenerationTask,
  Harness,
  hook,
  hookTask,
  LiveDoc,
  MemoryStorage,
  ProviderDoc,
  type Registry,
  type ToolExecutionResult,
  type ToolRegistration,
  ToolTask,
  UserEntry,
} from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createToolSearchExtension } from "@earendil-works/pi-durable/tool-search";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import type { Storage } from "@pol/host";
import {
  type AiBilling,
  type AiBudget,
  type AiSlot,
  asArray,
  asObject,
  type Meter,
  type ModelTarget,
  meterChat,
  modelMetadata,
  type RoutedChatMessage,
  readMeterNumber,
  SvcFailure,
} from "@pol/svc-kit";
import { Cid } from "@pol/zu";
import { archiveReading, type BotSkill, skillProposal, skillSaveParameters, stageBotMemory } from "./bot-skills.ts";
import { editorialSkills } from "./editorial-skills.ts";
import type { RunLease } from "./inbox.ts";
import { AgentInterruption, modelInterruption, serviceInterruption, toolInterruption } from "./interruption.ts";
import type { AgentChatAnswer, AgentChatRequest } from "./loop.ts";
import { createSandboxExecutionEnv, WORKSPACE_ROOT } from "./pi-env.ts";
import {
  applyConversationTaintScope,
  createPolDeliveryExtension,
  createPolPhotonImageProcessor,
  PolSessionMetaDoc,
  PolTaintDoc,
  readConversationTaint,
  scopeToTaintState,
} from "./pi-extensions.ts";
import { agentChatPurpose, createPolPiModels, POL_PI_PROVIDER_ID } from "./pi-models.ts";
import { PluginAgentTool } from "./plugin-tools.ts";
import { toolProgress } from "./progress.ts";
import { PublicationApproval } from "./receipts.ts";
import type { SandboxBackend } from "./sandbox.ts";
import { SandboxCapacityError } from "./sandbox-capacity.ts";
import type { AgentStore, DeliverableItem, OwnerQuestion, PendingApproval, PlanStepItem, StoredMessage } from "./store.ts";
import type { SubagentRequest } from "./subagents.ts";
import { type SessionTaintTracker, TaintFlowError } from "./taint.ts";
import { boundCliToolOutput, compactHostToolEventOutput, searchIndex } from "./tool-results.ts";
import { type AgentTool, buildProposedDraft, checkToolDestinationFlow, type ToolRegistry, type ToolRunContext } from "./tools.ts";
import { CITY_PUBLISH_TOOLS } from "./verification.ts";
import {
  extractArchiveCidRefs,
  inspectHostBlobAccess,
  MAX_WORKSPACE_TRANSFER_BYTES,
  normalizeWorkspaceRelPath,
  rawCidFromSha256Hex,
  readHostBlobBytes,
  type SandboxTransferEndpoint,
  sha256HexOf,
  writeFallbackHostBlob,
} from "./workspace-transfer.ts";

export { agentChatPurpose };

export interface DurableTurnSession {
  onSubagents?: ToolRunContext["onSubagents"];
  readonly routine?: boolean;
  readonly hasAttachments?: boolean;
  readonly jobId: string;
  readonly runKey?: string;
  readonly lease?: RunLease;
  readonly city: string;
  readonly citySite?: string;
  readonly asker: string;
  readonly owner: string;
  readonly holder?: string;
  readonly cap?: string;
  readonly bot?: string;
  readonly soul?: string;
  readonly plugins?: readonly string[];
  readonly pluginSchemas?: string;
  readonly allowedTools?: ReadonlySet<string>;
  readonly is?: ToolRunContext["is"];
  readonly slot: AiSlot;
  readonly think: boolean;
  thinkingLevel?: "off" | "low" | "high";
  readonly timeoutMs?: number;
  readonly stepCap: number;
  readonly tokenCap: number;
  readonly defaultStepTokens: number;
  readonly signal: AbortSignal;
  stepsUsed: number;
  tokensUsed: number;
  model?: string;
  interruption?: AgentInterruption;
  outputRecovery?: "reduced" | "stopped";
  toolInterruption?: AgentInterruption;
  readonly verifyReply?: (reply: string) => boolean;
  readonly verifyYield?: (reply: string) => { readonly ok: boolean; readonly text: string };
  readonly onInput?: (prompt: string, reply?: string, verified?: boolean) => void;
  readonly onTaintTransition?: () => Promise<void> | void;
  parkedApproval?: {
    readonly pending: PendingApproval;
    readonly question?: OwnerQuestion;
  };
  readonly onPlanUpdated?: (steps: readonly PlanStepItem[]) => Promise<void> | void;
  readonly onDeliverableAdded?: (deliverable: DeliverableItem) => Promise<void> | void;
  readonly onMemoryChanged?: () => Promise<void> | void;
  readonly onHandoff?: ToolRunContext["onHandoff"];
}

export function agentBilling(
  opts: { readonly ledger?: AiBudget | undefined; readonly meter: Meter },
  payer: string,
  purpose: string,
  task: string,
  step: string,
  bot?: string,
): AiBilling | undefined {
  if (!opts.ledger) return;
  const price = opts.meter.spec.costMicrosPerUnit;
  return {
    ledger: opts.ledger,
    payer,
    service: "agent",
    ...(bot ? { bot } : {}),
    purpose,
    task,
    step,
    ...(price !== undefined ? { microsPerMillionTokens: Math.round(readMeterNumber(price) * 1e6) } : {}),
  };
}

export interface AgentAccountingOptions {
  readonly city: string;
  readonly store: AgentStore;
  readonly storage?: Storage;
  readonly tools: ToolRegistry;
  readonly meter: Meter;
  readonly ledger?: AiBudget | undefined;
  readonly modelForSlot?: (slot: AiSlot) => ModelTarget;
  readonly taint: SessionTaintTracker;
  readonly callModel: (jobId: string, req: AgentChatRequest) => Promise<AgentChatAnswer>;
  readonly setLiveDraft?: (jobId: string, text: string) => void;
  readonly clearLiveDraft?: (jobId: string) => void;
  readonly hub?: ToolRunContext["hub"];
  readonly readWebPage?: ToolRunContext["readWebPage"];
  readonly searchWeb?: ToolRunContext["searchWeb"];
  readonly keepBlob?: ToolRunContext["keepBlob"];
  readonly drawIllustration?: ToolRunContext["drawIllustration"];
  readonly attachments?: ToolRunContext["attachments"];
  readonly transcribeAudio?: ToolRunContext["transcribeAudio"];
  readonly is?: ToolRunContext["is"];
  readonly now?: () => number;
}

const TRANSFER_MOUNT_PATH = "pol-agent-gate/";
const TRANSFER_METHODS = ["GET", "POST"] as const;
const MAX_TRANSFER_JSON_BYTES = 4 * 1024 * 1024;

interface TransferEntry {
  readonly tokenDigest: Buffer;
  readonly tokenLength: number;
  readonly mode: "pull" | "push";
  readonly jobId: string;
  readonly asker: string;
  readonly owner: string;
  readonly allowedPullCids: ReadonlySet<string>;
  archive?: Uint8Array;
  readonly expectedSha256?: string;
}

class TransferHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function transferJsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function transferErrorResponse(status: number, message: string, type = "invalid_request_error"): Response {
  return transferJsonResponse(status, { error: { message, type } });
}

function extractBearerToken(header: string | null): string | undefined {
  if (!header) return undefined;
  const m = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return m?.[1];
}

async function readTransferJsonBody(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (Buffer.byteLength(text, "utf8") > MAX_TRANSFER_JSON_BYTES) {
    throw new TransferHttpError(413, "request payload exceeds transfer limit");
  }
  if (!text.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new TransferHttpError(400, "request body must be valid JSON");
  }
  const obj = asObject(parsed);
  if (!obj) throw new TransferHttpError(400, "request body must be a JSON object");
  return obj;
}

async function readTransferBinaryBody(req: Request, maxBytes: number): Promise<Uint8Array> {
  const buf = new Uint8Array(await req.arrayBuffer());
  if (buf.byteLength > maxBytes) {
    throw new TransferHttpError(413, "binary payload exceeds transfer limit");
  }
  return buf;
}

function normalizeTransferPath(reqUrl: string, rest?: string): string {
  if (rest !== undefined) {
    return rest.replace(/^\/+|\/+$/g, "");
  }
  const pathname = new URL(reqUrl).pathname;
  const wellKnownPrefix = "/.well-known/pol-agent-gate/";
  if (pathname.startsWith(wellKnownPrefix)) {
    return pathname.slice(wellKnownPrefix.length).replace(/^\/+|\/+$/g, "");
  }
  const shortPrefix = "/pol-agent-gate/";
  if (pathname.startsWith(shortPrefix)) {
    return pathname.slice(shortPrefix.length).replace(/^\/+|\/+$/g, "");
  }
  return pathname.replace(/^\/+|\/+$/g, "");
}

export class AgentAccounting {
  readonly opts: AgentAccountingOptions;
  private readonly memoryWrites = new Map<string, Promise<boolean>>();
  private readonly transfers = new Map<string, TransferEntry>();
  private readonly ownerExternalizedCids = new Map<string, Set<string>>();
  readonly now: () => number;

  constructor(opts: AgentAccountingOptions) {
    this.opts = opts;
    this.now = opts.now ?? Date.now;
  }

  modelForSlot(slot: AiSlot): ModelTarget {
    return this.opts.modelForSlot?.(slot) ?? this.opts.hub?.aiChain(slot)[0] ?? { provider: "pol", model: "pol-routed" };
  }

  sharedSkills({ bot, owner, allowedTools }: Pick<DurableTurnSession, "bot" | "owner" | "allowedTools">): readonly BotSkill[] {
    return bot && owner === this.opts.city && allowedTools?.has("event_materials") && allowedTools.has("deliver_draft")
      ? editorialSkills
      : [];
  }

  async stageBotMemory(
    sandbox: SandboxBackend,
    session: Pick<DurableTurnSession, "jobId" | "owner" | "bot" | "signal" | "allowedTools" | "plugins">,
    timeoutMs: number,
    allowNet?: boolean,
  ): Promise<boolean> {
    const { jobId, owner, bot, signal } = session;
    if (!bot) return false;
    const write = () => {
      const recap = this.opts.store.recap(jobId);
      const skills = recap ? editorialSkills : this.sharedSkills(session);
      const archive = !recap && session.allowedTools?.has("search_records") && (!session.plugins || session.plugins.includes("archive"));
      const sessionIsTainted = allowNet === false || this.opts.taint.current(jobId).kind === "readers";
      const allMemories = recap ? [] : this.opts.store.listMemories(this.opts.city, owner, bot);
      const visibleMemories = sessionIsTainted ? allMemories : allMemories.filter((m) => !m.tainted);
      return stageBotMemory(sandbox, jobId, visibleMemories, timeoutMs, signal, allowNet, archive ? [...skills, archiveReading] : skills);
    };
    const previous = this.memoryWrites.get(jobId);
    const pending = previous ? previous.then(write, write) : write();
    this.memoryWrites.set(jobId, pending);
    try {
      return await pending;
    } finally {
      if (this.memoryWrites.get(jobId) === pending) this.memoryWrites.delete(jobId);
    }
  }

  checkBudget(asker: string): void {
    try {
      this.opts.meter.check(asker, 1);
      this.opts.ledger?.check(asker);
    } catch (error) {
      throw serviceInterruption(error) ?? error;
    }
  }

  billing(jobId: string | undefined, purpose: string): AiBilling | undefined {
    if (!this.opts.ledger) return;
    const job = jobId ? this.opts.store.getJob(jobId) : undefined;
    if (!job?.payer) throw new SvcFailure("deny", "The original request is missing its AI account.");
    const step = purpose === "tool" ? Math.max(1, job.stepsUsed) : job.stepsUsed + 1;
    return agentBilling(this.opts, job.payer, purpose, job.taskId ?? job.id, String(step), job.bot);
  }

  recordUsage(asker: string, messages: readonly StoredMessage[], answer: AgentChatAnswer) {
    const usage =
      answer.usage ??
      meterChat(
        { provider: "", model: answer.model },
        { messages, maxTokens: 0 },
        answer.text,
        answer.calls,
        answer.tokens > 0 ? { total_tokens: answer.tokens } : {},
      ).usage;
    const used = usage.inputTokens + usage.outputTokens;
    const rate = this.opts.meter.spec.costMicrosPerUnit;
    const costMicros = usage.costMicros ?? Math.round(used * (rate === undefined ? 0 : readMeterNumber(rate)));
    this.opts.meter.add(asker, used, this.opts.ledger ? 0 : costMicros);
    return { used, usage: { ...usage, costMicros, costSource: usage.costSource ?? "configured" } };
  }

  revokeToken(token: string): void {
    const digest = createHash("sha256").update(token).digest();
    for (const [entryId, entry] of this.transfers) {
      if (timingSafeEqual(digest, entry.tokenDigest) && token.length === entry.tokenLength) {
        this.transfers.delete(entryId);
      }
    }
  }

  revokeJob(jobId: string): void {
    for (const [entryId, entry] of this.transfers) {
      if (entry.jobId === jobId) {
        this.transfers.delete(entryId);
      }
    }
  }

  private rememberOwnerCid(owner: string, cid: string): void {
    let set = this.ownerExternalizedCids.get(owner);
    if (!set) {
      set = new Set();
      this.ownerExternalizedCids.set(owner, set);
    }
    set.add(cid);
  }

  issueWorkspacePull(opts: {
    readonly jobId: string;
    readonly asker: string;
    readonly owner: string;
    readonly archive: Uint8Array;
    readonly gateUrl: string;
  }): SandboxTransferEndpoint {
    const token = `pgx_${randomBytes(32).toString("base64url")}`;
    const expectedSha256 = sha256HexOf(opts.archive);
    const allowedPullCids = extractArchiveCidRefs(opts.archive);
    for (const cid of allowedPullCids) this.rememberOwnerCid(opts.owner, cid);
    this.transfers.set(randomUUID(), {
      tokenDigest: createHash("sha256").update(token).digest(),
      tokenLength: token.length,
      mode: "pull",
      jobId: opts.jobId,
      asker: opts.asker,
      owner: opts.owner,
      allowedPullCids,
      archive: opts.archive,
      expectedSha256,
    });
    return {
      mode: "pull",
      url: `${opts.gateUrl.replace(/\/+$/, "")}/transfer`,
      token,
      expectedSha256,
    };
  }

  issueWorkspacePush(opts: {
    readonly jobId: string;
    readonly asker: string;
    readonly owner: string;
    readonly gateUrl: string;
  }): SandboxTransferEndpoint & { takeArchive(): Uint8Array | undefined } {
    const token = `pgx_${randomBytes(32).toString("base64url")}`;
    const entry: TransferEntry = {
      tokenDigest: createHash("sha256").update(token).digest(),
      tokenLength: token.length,
      mode: "push",
      jobId: opts.jobId,
      asker: opts.asker,
      owner: opts.owner,
      allowedPullCids: new Set(),
    };
    this.transfers.set(randomUUID(), entry);
    return {
      mode: "push",
      url: `${opts.gateUrl.replace(/\/+$/, "")}/transfer`,
      token,
      takeArchive: () => entry.archive,
    };
  }

  private authenticateTransfer(req: Request): TransferEntry | undefined {
    const candidate = extractBearerToken(req.headers.get("authorization"));
    if (!candidate?.startsWith("pgx_")) return undefined;
    const candidateDigest = createHash("sha256").update(candidate).digest();
    let matched: TransferEntry | undefined;
    for (const entry of this.transfers.values()) {
      const digestEqual = timingSafeEqual(candidateDigest, entry.tokenDigest);
      if (digestEqual && candidate.length === entry.tokenLength) {
        matched = entry;
      }
    }
    return matched;
  }

  private async handleTransfer(req: Request, subpath: string, entry: TransferEntry): Promise<Response> {
    if (entry.mode === "pull") {
      if (req.method === "GET" && subpath === "transfer/archive") {
        if (!entry.archive) return transferErrorResponse(404, "workspace archive is unavailable", "not_found_error");
        return new Response(Buffer.from(entry.archive), {
          status: 200,
          headers: {
            "content-type": "application/octet-stream",
            "content-length": String(entry.archive.byteLength),
            "cache-control": "no-store",
            ...(entry.expectedSha256 ? { "x-pol-sha256": entry.expectedSha256 } : {}),
          },
        });
      }
      if (req.method === "GET" && subpath.startsWith("transfer/blob/")) {
        const rawCid = decodeURIComponent(subpath.slice("transfer/blob/".length)).trim();
        if (!entry.allowedPullCids.has(rawCid)) {
          return transferErrorResponse(403, "blob is not referenced by this checkpoint", "permission_error");
        }
        let cid: Cid;
        try {
          cid = Cid.parse(rawCid);
        } catch {
          return transferErrorResponse(400, "invalid blob cid");
        }
        const access = inspectHostBlobAccess(this.opts.storage, entry.asker, entry.owner, cid);
        if (access.deniedByForeignRecord) {
          return transferErrorResponse(403, "blob belongs to another user's private record", "permission_error");
        }
        const bytes = readHostBlobBytes(this.opts.storage, cid);
        if (!bytes) {
          return transferErrorResponse(404, "blob not found", "not_found_error");
        }
        return new Response(Buffer.from(bytes), {
          status: 200,
          headers: {
            "content-type": "application/octet-stream",
            "content-length": String(bytes.byteLength),
            "cache-control": "no-store",
          },
        });
      }
      return transferErrorResponse(404, `unknown pull endpoint: ${subpath}`, "not_found_error");
    }

    if (req.method === "POST" && subpath === "transfer/check") {
      const body = await readTransferJsonBody(req);
      const rawFiles = asArray(body.files) ?? [];
      const out: Array<{ readonly path: string; readonly cid: string; readonly needUpload: boolean }> = [];
      for (const item of rawFiles) {
        const rec = asObject(item);
        if (!rec || typeof rec.path !== "string" || typeof rec.sha256 !== "string") continue;
        const cleanPath = normalizeWorkspaceRelPath(rec.path);
        const cid = rawCidFromSha256Hex(rec.sha256);
        const cidStr = cid.toString();
        const access = inspectHostBlobAccess(this.opts.storage, entry.asker, entry.owner, cid);
        const knownForOwner = this.ownerExternalizedCids.get(entry.owner)?.has(cidStr) === true;
        const alreadyHeld = access.exists && !access.deniedByForeignRecord && (access.authorizedByRecord || knownForOwner);
        if (alreadyHeld) this.rememberOwnerCid(entry.owner, cidStr);
        out.push({ path: cleanPath, cid: cidStr, needUpload: !alreadyHeld });
      }
      return transferJsonResponse(200, { ok: true, files: out });
    }

    if (req.method === "POST" && subpath === "transfer/blob") {
      const bytes = await readTransferBinaryBody(req, MAX_WORKSPACE_TRANSFER_BYTES);
      const expectedSha = req.headers.get("x-pol-sha256")?.trim().toLowerCase();
      const actualSha = sha256HexOf(bytes);
      if (!expectedSha || actualSha !== expectedSha) {
        return transferErrorResponse(400, "uploaded blob SHA-256 mismatch");
      }
      const kept = this.opts.keepBlob
        ? await this.opts.keepBlob(bytes, "application/octet-stream")
        : this.opts.storage
          ? writeFallbackHostBlob(this.opts.storage, bytes)
          : { cid: rawCidFromSha256Hex(actualSha).toString(), size: bytes.byteLength };
      this.rememberOwnerCid(entry.owner, kept.cid);
      return transferJsonResponse(200, { ok: true, cid: kept.cid, size: kept.size });
    }

    if (req.method === "POST" && subpath === "transfer/archive") {
      const bytes = await readTransferBinaryBody(req, MAX_WORKSPACE_TRANSFER_BYTES);
      const expectedSha = req.headers.get("x-pol-sha256")?.trim().toLowerCase();
      const actualSha = sha256HexOf(bytes);
      if (!expectedSha || actualSha !== expectedSha) {
        return transferErrorResponse(400, "uploaded archive SHA-256 mismatch");
      }
      entry.archive = bytes;
      return transferJsonResponse(200, { ok: true, bytes: bytes.byteLength });
    }

    return transferErrorResponse(404, `unknown push endpoint: ${subpath}`, "not_found_error");
  }

  route(): {
    readonly path: string;
    readonly methods: readonly string[];
    handle(req: Request, rest: string): Promise<Response>;
  } {
    return {
      path: TRANSFER_MOUNT_PATH,
      methods: TRANSFER_METHODS,
      handle: (req, rest) => this.handle(req, rest),
    };
  }

  async handle(req: Request, rest?: string): Promise<Response> {
    const subpath = normalizeTransferPath(req.url, rest);
    if (subpath === "transfer" || subpath.startsWith("transfer/")) {
      const transfer = this.authenticateTransfer(req);
      if (!transfer) {
        return transferErrorResponse(401, "invalid or expired workspace transfer token", "authentication_error");
      }
      try {
        return await this.handleTransfer(req, subpath, transfer);
      } catch (err) {
        if (err instanceof TransferHttpError) return transferErrorResponse(err.status, err.message);
        return transferErrorResponse(400, err instanceof Error ? err.message : "workspace transfer failed");
      }
    }
    return transferErrorResponse(404, `unknown endpoint: ${subpath}`, "not_found_error");
  }
}

function stepOutputLimit(session: DurableTurnSession, modelLimit = Infinity): number {
  return Math.max(1, Math.min(session.defaultStepTokens, modelLimit, session.tokenCap - session.tokensUsed));
}

function normalizeAnswerToolCalls(rawCalls: readonly unknown[] | undefined): Array<{
  readonly id: string;
  readonly type: "function";
  readonly function: { readonly name: string; readonly arguments: string };
}> {
  if (!rawCalls || rawCalls.length === 0) return [];
  const out: Array<{
    readonly id: string;
    readonly type: "function";
    readonly function: { readonly name: string; readonly arguments: string };
  }> = [];
  for (let i = 0; i < rawCalls.length; i++) {
    const item = asObject(rawCalls[i]);
    const fn = asObject(item?.function);
    const name = typeof fn?.name === "string" ? fn.name : "";
    if (!name) continue;
    const id = typeof item?.id === "string" && item.id.trim() !== "" ? item.id : `call_${i + 1}`;
    const rawArgs = fn?.arguments;
    const args = typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs ?? {});
    out.push({
      id,
      type: "function",
      function: { name, arguments: args },
    });
  }
  return out;
}

function resolveThinkingLevel(
  session: Pick<DurableTurnSession, "think" | "routine" | "hasAttachments" | "slot">,
  prompt: string,
  target: ModelTarget,
  isRecap: boolean,
): "off" | "low" | "high" {
  if (!session.think || modelMetadata(target).reasoning === false) return "off";
  if (isRecap || session.routine || session.hasAttachments) return "high";
  const clean = prompt.trim();
  if (clean.length >= 160 || clean.includes("\n")) return "high";
  return "low";
}

function extractAssistantText(message: AssistantMessage | undefined): string {
  if (!message) return "";
  return message.content
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
}

function canonicalPolToolName(rawName: string): string {
  return rawName.startsWith("pol_") ? rawName.slice(4) : rawName;
}

function relaxPolToolSchema(raw: unknown): Record<string, unknown> {
  const obj = asObject(raw);
  if (!obj) return { type: "object", additionalProperties: true };
  const propsObj = asObject(obj.properties);
  const nextProps: Record<string, unknown> = {};
  if (propsObj) {
    for (const [k, v] of Object.entries(propsObj)) {
      const prop = asObject(v);
      nextProps[k] = prop
        ? {
            ...(typeof prop.description === "string" ? { description: prop.description } : {}),
          }
        : {};
    }
  }
  return {
    type: "object",
    ...(typeof obj.description === "string" ? { description: obj.description } : {}),
    properties: nextProps,
    additionalProperties: true,
  };
}

function createLsTool(): ToolRegistration {
  return defineTool({
    name: "ls",
    description: "List entries in a workspace directory.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Directory path relative to /workspace." },
      },
    },
    replay: "safe",
    executionMode: "parallel",
    async execute(rawArgs, api, context) {
      if (!api.env) {
        return {
          isError: true,
          output: [{ type: "text", text: "No execution environment available" }],
        };
      }
      const argsObj = asObject(rawArgs) ?? {};
      const dirPath = typeof argsObj.path === "string" && argsObj.path.trim() !== "" ? argsObj.path.trim() : ".";
      const listed = await api.env.listDir(dirPath, context);
      if (!listed.ok) {
        return {
          isError: true,
          output: [{ type: "text", text: listed.error.message }],
        };
      }
      const names = [...listed.value]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((entry) => (entry.kind === "directory" ? `${entry.name}/` : entry.name));
      return {
        output: [{ type: "text", text: names.join("\n") || "(empty)" }],
      };
    },
  });
}

const TerminateAfterApprovalTask = defineTask<null, { phase: "done" }, { readonly terminate: true }>({
  name: "pol.park_terminate",
  version: 1,
  initial: () => ({ phase: "done" }),
  phases: {
    async done(_task, runtime, context) {
      await runtime.commit(
        () => ({
          status: "terminal",
          outcome: { status: "completed", result: { terminate: true as const } },
        }),
        context,
      );
    },
  },
  async abort(_task, runtime, context) {
    await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
  },
});

const LiveSteerTask = defineTask<{ readonly prompt: string }, { phase: "steer" }, Record<string, never>>({
  name: "pol.live_steer",
  version: 1,
  initial: () => ({ phase: "steer" }),
  phases: {
    async steer(task, runtime, context) {
      const handle = await runtime.conversation(runtime.conversationId, context);
      await runtime.commit(async (tx) => {
        if (handle) {
          await handle.submit(tx, {
            type: "input",
            content: task.input.prompt,
            whenBusy: "steer",
          });
        }
        return {
          status: "terminal",
          outcome: { status: "completed", result: {} },
        };
      }, context);
    },
  },
  async abort(_task, runtime, context) {
    await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
  },
});

interface ActiveConversationContext {
  readonly accounting: AgentAccounting;
  readonly session: DurableTurnSession;
  readonly sandbox: SandboxBackend;
  readonly sandboxTimeoutMs: number;
  readonly deadlineMs: number;
  readonly abortTurn: (err?: unknown) => void;
  allowNet: boolean;
  capacityError?: SandboxCapacityError;
  readonly executedCalls: Set<string>;
  readonly startedCalls: Set<string>;
  readonly availablePolTools: ReadonlyMap<string, AgentTool>;
  previousReply?: string;
  pendingStepMeta?: {
    readonly step: number;
    readonly model: string;
    readonly tokens: number;
    readonly usage: ReturnType<AgentAccounting["recordUsage"]>["usage"];
    readonly cut: boolean;
  };
  pendingYieldOutcome?: {
    readonly ok: boolean;
    readonly text: string;
  };
  verifiedEntryId?: number;
}

export interface RunDurableTurnOptions {
  readonly accounting: AgentAccounting;
  readonly sandbox: SandboxBackend;
  readonly sandboxTimeoutMs: number;
  readonly store: AgentStore;
  readonly session: DurableTurnSession;
  readonly systemPrompt: string;
  readonly prompt: string;
  readonly timeoutMs: number;
  readonly allowNet?: boolean;
  readonly forkFrom?: { readonly jobId: string; readonly seq: number };
  readonly seedMessages?: readonly StoredMessage[];
}

export interface DurableTurnResult {
  readonly text: string;
  readonly stepsUsed: number;
  readonly tokensUsed: number;
  readonly model?: string;
  readonly parkedApproval?: {
    readonly pending: PendingApproval;
    readonly question?: OwnerQuestion;
  };
  readonly interruption?: AgentInterruption;
  readonly error?: string;
  readonly conversationId?: number;
  readonly latestEntryId?: number;
  readonly verifiedEntryId?: number;
}

const CORE_CODING_TOOL_NAMES = ["read", "write", "edit", "bash", "ls", "tool_search", "codemode"] as const;

class DurableHostCore {
  readonly activeConversations = new Map<ConversationId, ActiveConversationContext>();
  readonly providerSessions = new Map<string, ConversationId>();
  private readonly knownPolTools = new Map<string, AgentTool>();
  private installedPolToolFingerprint = "";
  private readonly fallbackAccounting: AgentAccounting;
  readonly storage: DurableStorage;
  readonly codemodeSandbox: CodemodeSandbox;
  readonly registry: Registry;
  harness!: Harness;

  private constructor(fallbackAccounting: AgentAccounting, storage: DurableStorage, codemodeSandbox: CodemodeSandbox, registry: Registry) {
    this.fallbackAccounting = fallbackAccounting;
    this.storage = storage;
    this.codemodeSandbox = codemodeSandbox;
    this.registry = registry;
  }

  private currentNow(): number {
    for (const active of this.activeConversations.values()) {
      return active.accounting.now();
    }
    return this.fallbackAccounting.now();
  }

  resolvePolToolName(available: ReadonlyMap<string, AgentTool>, rawName: string): string {
    if (available.has(rawName)) return rawName;
    if (rawName.startsWith("pol_") && available.has(rawName.slice(4))) return rawName.slice(4);
    if (this.knownPolTools.has(rawName)) return rawName;
    if (rawName.startsWith("pol_") && this.knownPolTools.has(rawName.slice(4))) return rawName.slice(4);
    return canonicalPolToolName(rawName);
  }

  private buildPolToolRegistrations(): ToolRegistration[] {
    return [...this.knownPolTools.values()].map((toolDef) => {
      const polName = toolDef.name.startsWith("pol_") ? toolDef.name : `pol_${toolDef.name}`;
      return defineTool({
        name: polName,
        description: toolDef.description,
        parameters: relaxPolToolSchema(toolDef.parameters),
        executionMode: "sequential",
        execute: async (rawArgs, api, context) => {
          const active = this.activeConversations.get(api.conversationId);
          if (!active) {
            return {
              isError: true,
              output: [{ type: "text", text: "No active session for this tool call." }],
            };
          }
          const { accounting, session } = active;
          const store = accounting.opts.store;
          return store.inbox.withRun(session.lease, async () => {
            store.inbox.assertCurrent(session.lease);
            if (session.parkedApproval) {
              return {
                isError: true,
                output: [{ type: "text", text: "A decision is pending." }],
                control: { terminate: true },
              };
            }
            const canonical = toolDef.name;
            const currentDef = active.availablePolTools.get(canonical);
            if (!currentDef) {
              const msg = `Tool ${canonical} not found`;
              active.executedCalls.add(api.callId);
              store.appendEvent(
                session.jobId,
                "tool_result",
                { callId: api.callId, tool: canonical, result: { error: msg } },
                accounting.now(),
              );
              return {
                isError: true,
                output: [{ type: "text", text: msg }],
              };
            }
            const args = (asObject(rawArgs) ?? {}) as Record<string, unknown>;
            if (currentDef instanceof PluginAgentTool && currentDef.needsApproval) {
              try {
                currentDef.parseArguments(args);
              } catch (err) {
                const msg = err instanceof Error ? err.message : "Invalid command arguments.";
                active.executedCalls.add(api.callId);
                store.appendEvent(
                  session.jobId,
                  "tool_result",
                  { callId: api.callId, tool: canonical, result: { error: msg } },
                  accounting.now(),
                );
                return {
                  isError: true,
                  output: [{ type: "text", text: msg }],
                };
              }
            }

            const callId =
              currentDef instanceof PluginAgentTool && currentDef.needsApproval
                ? currentDef.approvalId()
                : CITY_PUBLISH_TOOLS.has(canonical)
                  ? randomUUID()
                  : api.callId;

            const currentScope = await readConversationTaint(api, api.conversationId, context);
            const taintTracker = accounting.opts.taint;
            if (currentScope.kind === "readers") {
              taintTracker.hydrate(session.jobId, currentScope);
            }

            const isFn = session.is ?? accounting.opts.is;
            const toolCtx: ToolRunContext = {
              billing: accounting.billing(session.jobId, "tool"),
              ...(session.lease ? { lease: session.lease } : {}),
              publication: { kind: session.routine ? "routine" : "foreground", callId },
              city: session.city,
              ...(session.citySite !== undefined ? { citySite: session.citySite } : {}),
              asker: session.asker,
              owner: session.owner,
              ...(session.holder !== undefined ? { holder: session.holder } : {}),
              ...(session.cap !== undefined ? { cap: session.cap } : {}),
              ...(session.bot !== undefined ? { bot: session.bot } : {}),
              store,
              jobId: session.jobId,
              ...(session.runKey !== undefined ? { runKey: session.runKey } : {}),
              signal: context.abortSignal ?? session.signal,
              ...(session.plugins !== undefined ? { allowedPlugins: session.plugins } : {}),
              ...(session.allowedTools ? { allowedTools: session.allowedTools } : {}),
              ...(accounting.opts.hub ? { hub: accounting.opts.hub } : {}),
              ...(accounting.opts.readWebPage ? { readWebPage: accounting.opts.readWebPage } : {}),
              ...(accounting.opts.searchWeb ? { searchWeb: accounting.opts.searchWeb } : {}),
              ...(isFn ? { is: isFn } : {}),
              getTaint: () => taintTracker.current(session.jobId),
              ...(session.onPlanUpdated ? { onPlanUpdated: session.onPlanUpdated } : {}),
              ...(session.onDeliverableAdded ? { onDeliverableAdded: session.onDeliverableAdded } : {}),
              ...(session.onMemoryChanged ? { onMemoryChanged: session.onMemoryChanged } : {}),
              ...(session.onHandoff ? { onHandoff: session.onHandoff } : {}),
              ...(session.onSubagents ? { onSubagents: session.onSubagents } : {}),
              ...(accounting.opts.keepBlob ? { keepBlob: accounting.opts.keepBlob } : {}),
              ...(accounting.opts.drawIllustration ? { drawIllustration: accounting.opts.drawIllustration } : {}),
              attachments: accounting.opts.attachments ?? accounting.opts.tools.attachments,
              ...(accounting.opts.transcribeAudio ? { transcribeAudio: accounting.opts.transcribeAudio } : {}),
              callModel: async (subReq) => {
                accounting.checkBudget(session.asker);
                const ans = await accounting.opts.callModel(session.jobId, {
                  messages: subReq.messages,
                  slot: subReq.slot,
                  purpose: subReq.slot === "writing" ? "writing" : "tool",
                  maxTokens: subReq.maxTokens,
                  think: subReq.think,
                  user: createHash("sha256").update(`${session.city}${session.asker}`).digest("hex").slice(0, 16),
                  onTextDelta: () => undefined,
                });
                const { used } = accounting.recordUsage(session.asker, subReq.messages, ans);
                session.tokensUsed += used;
                store.updateJob(session.jobId, { tokensUsed: session.tokensUsed, updatedAt: accounting.now() });
                return {
                  text: ans.text,
                  model: ans.model,
                  tokens: used,
                };
              },
              now: accounting.now,
            };

            const flow = checkToolDestinationFlow(currentDef, args, toolCtx, taintTracker.current(session.jobId));
            if (!flow.ok) {
              const blocked = {
                blocked: true,
                code: flow.code,
                error: flow.reason,
                taintSources: [...flow.sources],
              };
              active.executedCalls.add(api.callId);
              store.appendEvent(session.jobId, "tool_result", { callId, tool: canonical, result: blocked }, accounting.now());
              return {
                isError: true,
                output: [{ type: "text", text: JSON.stringify(blocked) }],
              };
            }

            if (canonical === "ask_owner") {
              const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
              const rawOptions = asArray(args.options) ?? [];
              const options = rawOptions
                .filter((item): item is string => typeof item === "string" && item.trim() !== "")
                .map((s) => s.trim());
              if (!prompt) {
                const msg = "ask_owner requires a non-empty prompt";
                active.executedCalls.add(api.callId);
                store.appendEvent(session.jobId, "tool_result", { callId, tool: canonical, result: { error: msg } }, accounting.now());
                return {
                  isError: true,
                  output: [{ type: "text", text: msg }],
                };
              }
              const normalizedArgs = { prompt, options };
              const pending: PendingApproval = {
                callId,
                tool: "ask_owner",
                input: JSON.stringify(normalizedArgs),
              };
              const question: OwnerQuestion = { callId, prompt, options };
              session.parkedApproval = { pending, question };
              active.executedCalls.add(api.callId);
              const now = accounting.now();
              store.appendEvent(session.jobId, "question", question, now);
              store.appendEvent(session.jobId, "approval_req", { callId, tool: "ask_owner", input: pending.input, question }, now);
              return {
                output: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      ok: true,
                      parked: true,
                      status: "waiting_approval",
                      callId,
                      message: "Question delivered to the task owner; end your turn now and wait for the owner response.",
                    }),
                  },
                ],
                control: { terminate: true },
              };
            }

            const needsApproval =
              typeof currentDef.needsApproval === "function" ? currentDef.needsApproval(args, toolCtx) : currentDef.needsApproval === true;
            if (needsApproval) {
              let input: string;
              try {
                input = JSON.stringify(canonical === "skill_save" ? skillProposal(args, accounting.sharedSkills(session)) : args);
              } catch (error) {
                const msg = error instanceof Error ? error.message : "Invalid approval request.";
                active.executedCalls.add(api.callId);
                store.appendEvent(session.jobId, "tool_result", { callId, tool: canonical, result: { error: msg } }, accounting.now());
                return {
                  isError: true,
                  output: [{ type: "text", text: msg }],
                };
              }
              const pending: PendingApproval = {
                callId,
                tool: canonical,
                input,
              };
              const draftPreview =
                canonical === "propose_draft" ? buildProposedDraft(args, toolCtx, taintTracker.current(session.jobId)) : undefined;
              session.parkedApproval = { pending };
              active.executedCalls.add(api.callId);
              store.appendEvent(
                session.jobId,
                "approval_req",
                {
                  callId,
                  tool: canonical,
                  input: pending.input,
                  ...(draftPreview ? { draft: draftPreview } : {}),
                },
                accounting.now(),
              );
              return {
                output: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      ok: true,
                      parked: true,
                      status: "waiting_approval",
                      callId,
                      ...(draftPreview ? { draft: draftPreview } : {}),
                    }),
                  },
                ],
                control: { terminate: true },
              };
            }

            const wasTainted = taintTracker.current(session.jobId).kind === "readers";
            active.startedCalls.add(api.callId);
            active.executedCalls.add(api.callId);
            store.appendEvent(session.jobId, "tool_call", { callId, tool: canonical, input: args }, accounting.now());
            try {
              const output = await currentDef.execute(args, toolCtx);
              const afterScope = taintTracker.current(session.jobId);
              if (afterScope.kind === "readers") {
                await api.commit((tx) => applyConversationTaintScope(tx, api.conversationId, afterScope), context);
                if (!wasTainted) {
                  active.allowNet = false;
                  await session.onTaintTransition?.();
                }
              }
              const result = canonical === "search_records" ? searchIndex(output) : output;
              if (result instanceof PublicationApproval) {
                const pending: PendingApproval = { callId: result.callId, tool: canonical, input: JSON.stringify(args) };
                session.parkedApproval = { pending };
                store.appendEvent(session.jobId, "approval_req", pending, accounting.now());
                return {
                  output: [
                    {
                      type: "text",
                      text: JSON.stringify({ ok: true, parked: true, status: "waiting_approval", callId: result.callId }),
                    },
                  ],
                  control: { terminate: true },
                };
              }
              if (asObject(result)?.error) session.toolInterruption = new AgentInterruption("tool");
              else delete session.toolInterruption;
              store.appendEvent(session.jobId, "tool_result", { callId, tool: canonical, result }, accounting.now());
              return {
                output: [{ type: "text", text: typeof result === "string" ? result : JSON.stringify(result) }],
              };
            } catch (err) {
              if (err instanceof TaintFlowError) {
                const blocked = {
                  blocked: true,
                  code: err.code,
                  error: err.message,
                  taintSources: [...err.sources],
                };
                store.appendEvent(session.jobId, "tool_result", { callId, tool: canonical, result: blocked }, accounting.now());
                return {
                  isError: true,
                  output: [{ type: "text", text: JSON.stringify(blocked) }],
                };
              }
              const interruption = toolInterruption(canonical, err);
              session.toolInterruption = interruption ?? new AgentInterruption("tool");
              const message = interruption?.message ?? (err instanceof Error ? err.message : session.toolInterruption.message);
              const errPayload = { error: message, ...(interruption ? { interruption: interruption.kind } : {}) };
              store.appendEvent(session.jobId, "tool_result", { callId, tool: canonical, result: errPayload }, accounting.now());
              return {
                isError: true,
                output: [{ type: "text", text: message }],
              };
            }
          });
        },
      });
    });
  }

  syncPolToolsRegistry(accounting: AgentAccounting): void {
    for (const toolDef of accounting.opts.tools.list(true)) {
      this.knownPolTools.set(toolDef.name, toolDef);
    }
    const fingerprint = [...this.knownPolTools.values()].map((t) => `${t.name}:${JSON.stringify(t.parameters)}`).join("|");
    if (fingerprint === this.installedPolToolFingerprint) return;
    this.installedPolToolFingerprint = fingerprint;
    this.registry.install(
      defineExtension({
        name: "pol.tools",
        namespace: {
          name: "pol",
          description: "Pol city, draft, memory, routine, and plugin tools.",
        },
        tools: this.buildPolToolRegistrations(),
      }),
    );
  }

  static async create(initialAccounting: AgentAccounting, dbPath: string | undefined): Promise<DurableHostCore> {
    return initialAccounting.opts.store.inbox.withRun(undefined, async () => {
      const storage: DurableStorage = dbPath ? await openNodeSqliteStorage(dbPath) : new MemoryStorage();
      const images = await createPolPhotonImageProcessor();
      const codemodeSandbox = new CodemodeSandbox();
      const registry = createRegistry();
      const core = new DurableHostCore(initialAccounting, storage, codemodeSandbox, registry);

      registry.install(createCodingTools({ images }));
      registry.install(defineExtension({ name: "pol.ls", tools: [createLsTool()] }));
      registry.install(createToolSearchExtension());
      registry.install(createCodemodeExtension({ sandbox: codemodeSandbox }));

      registry.install(
        createPolDeliveryExtension({
          verify: (answer, api) => {
            const active = core.activeConversations.get(api.conversationId);
            if (!active) return undefined;
            const { accounting, session } = active;
            const store = accounting.opts.store;
            return store.inbox.withRun(session.lease, () => {
              const reply = extractAssistantText(answer);
              if (answer.stopReason === "length" || active.pendingStepMeta?.cut) {
                active.pendingYieldOutcome = { ok: false, text: reply };
                return undefined;
              }
              if (session.verifyYield) {
                active.pendingYieldOutcome = session.verifyYield(reply);
              } else if (session.verifyReply) {
                active.pendingYieldOutcome = { ok: Boolean(reply && session.verifyReply(reply)), text: reply };
              } else {
                active.pendingYieldOutcome = { ok: reply.length > 0, text: reply };
              }
              return undefined;
            });
          },
        }),
      );

      registry.install(
        defineExtension({
          name: "pol.runtime",
          tasks: [TerminateAfterApprovalTask, LiveSteerTask],
          hooks: [
            hook(ToolTask, {
              beforeTool: async (call, api) => {
                const active = core.activeConversations.get(api.conversationId);
                if (!active) return undefined;
                const { accounting, session } = active;
                return accounting.opts.store.inbox.withRun(session.lease, () => {
                  accounting.opts.store.inbox.assertCurrent(session.lease);
                  if (session.parkedApproval) {
                    return { block: "A decision is pending." };
                  }
                  if (!call.name.startsWith("pol_") && !active.startedCalls.has(call.id)) {
                    active.startedCalls.add(call.id);
                    accounting.opts.store.appendEvent(
                      session.jobId,
                      "tool_call",
                      { callId: call.id, tool: call.name, input: call.arguments ?? {} },
                      accounting.now(),
                    );
                  }
                  return undefined;
                });
              },
              afterTool: async (call, result, api, context): Promise<ToolExecutionResult | undefined> => {
                const active = core.activeConversations.get(api.conversationId);
                if (!active) return undefined;
                const { accounting, session } = active;
                const store = accounting.opts.store;
                return store.inbox.withRun(session.lease, async () => {
                  const canonical = core.resolvePolToolName(active.availablePolTools, call.name);
                  const unavailable = result.diagnostics?.some((d) => d.code === "tool_unavailable") === true;

                  let nextResult: ToolExecutionResult = result;
                  if (unavailable) {
                    const notFoundText = `Tool ${canonical} not found`;
                    nextResult = {
                      ...result,
                      isError: true,
                      output: [{ type: "text", text: notFoundText }],
                    };
                  } else if (call.name === "bash" && !result.isError && result.output?.length === 1 && result.output[0]?.type === "text") {
                    const env = createSandboxExecutionEnv({
                      sandbox: active.sandbox,
                      sessionId: session.jobId,
                      cwd: WORKSPACE_ROOT,
                      defaultTimeoutMs: () => active.sandboxTimeoutMs,
                      allowNet: () => active.allowNet,
                    });
                    const cmd =
                      typeof asObject(call.arguments)?.command === "string" ? String(asObject(call.arguments)?.command) : undefined;
                    const detailsObj = asObject(result.details);
                    const fullPath = typeof detailsObj?.fullOutputPath === "string" ? detailsObj.fullOutputPath : undefined;
                    const bounded = await boundCliToolOutput(
                      {
                        toolName: "bash",
                        ...(cmd !== undefined ? { input: { command: cmd } } : {}),
                        content: [{ type: "text", text: result.output[0].text }],
                        ...(fullPath !== undefined ? { details: { fullOutputPath: fullPath } } : {}),
                        isError: false,
                      },
                      {
                        statSize: async (p) => {
                          const info = await env.fileInfo(p, context);
                          if (!info.ok) throw info.error;
                          return info.value.size;
                        },
                        readText: async (p) => {
                          const read = await env.readTextFile(p, context);
                          if (!read.ok) throw read.error;
                          return read.value;
                        },
                        writeSpill: async (raw) => {
                          const spillTarget = `${WORKSPACE_ROOT}/.pol/results/${randomUUID()}.txt`;
                          const wrote = await env.writeFile(spillTarget, raw, context);
                          if (!wrote.ok) throw wrote.error;
                          return spillTarget;
                        },
                      },
                    );
                    if (bounded) {
                      nextResult = {
                        ...result,
                        output: bounded.content,
                      };
                    }
                  }

                  if (!active.executedCalls.has(call.id)) {
                    active.executedCalls.add(call.id);
                    const outText =
                      nextResult.output
                        ?.filter((b): b is TextContent => b.type === "text")
                        .map((b) => b.text)
                        .join("\n") ||
                      nextResult.diagnostics?.map((d) => d.message).join("; ") ||
                      (nextResult.isError ? "Tool failed" : "");
                    if (!active.startedCalls.has(call.id)) {
                      active.startedCalls.add(call.id);
                      store.appendEvent(
                        session.jobId,
                        "tool_call",
                        { callId: call.id, tool: canonical, input: call.arguments ?? {} },
                        accounting.now(),
                      );
                    }
                    if (nextResult.isError) {
                      session.toolInterruption ??= new AgentInterruption("tool");
                    } else {
                      delete session.toolInterruption;
                    }
                    const cmdArg =
                      typeof asObject(call.arguments)?.command === "string" ? String(asObject(call.arguments)?.command) : undefined;
                    const hostLoggedText = compactHostToolEventOutput(call.name, cmdArg, outText, nextResult.isError === true);
                    store.appendEvent(
                      session.jobId,
                      "tool_result",
                      {
                        callId: call.id,
                        tool: canonical,
                        result: nextResult.isError ? { error: hostLoggedText } : { output: hostLoggedText },
                      },
                      accounting.now(),
                    );
                  }

                  return nextResult === result ? undefined : nextResult;
                });
              },
            }),
            hook(GenerationTask, {
              afterTools: async (_assistant, _results, api) => {
                const active = core.activeConversations.get(api.conversationId);
                if (!active) return undefined;
                const { accounting, session } = active;
                const store = accounting.opts.store;
                return store.inbox.withRun(session.lease, () => {
                  if (session.parkedApproval) {
                    return { tasks: [hookTask(TerminateAfterApprovalTask, null)] };
                  }
                  const ready =
                    !session.routine &&
                    !session.interruption &&
                    session.stepsUsed < session.stepCap &&
                    session.tokensUsed < session.tokenCap &&
                    session.lease?.jobId === session.jobId;
                  if (!ready || !session.lease) return undefined;
                  const live = store.inbox.nextLive(session.lease, session.asker);
                  if (!live || live.deliverAs !== "steer") return undefined;
                  store.inbox.dispatchLive(session.lease, session.asker, live);
                  delete active.previousReply;
                  session.onInput?.(live.prompt);
                  return { tasks: [hookTask(LiveSteerTask, { prompt: live.prompt })] };
                });
              },
              onYield: async (answer, api) => {
                const active = core.activeConversations.get(api.conversationId);
                if (!active) return undefined;
                const { accounting, session } = active;
                const store = accounting.opts.store;
                return store.inbox.withRun(session.lease, () => {
                  if (session.parkedApproval || session.interruption || session.routine) return undefined;
                  if (session.stepsUsed >= session.stepCap || session.tokensUsed >= session.tokenCap) return undefined;
                  if (!session.lease || session.lease.jobId !== session.jobId) return undefined;
                  const live = store.inbox.nextLive(session.lease, session.asker);
                  if (!live) return undefined;
                  const reply = active.pendingYieldOutcome?.text || extractAssistantText(answer);
                  const verified = active.pendingYieldOutcome
                    ? active.pendingYieldOutcome.ok
                    : Boolean(reply && session.verifyReply?.(reply));
                  store.inbox.dispatchLive(session.lease, session.asker, live);
                  delete active.previousReply;
                  session.onInput?.(live.prompt, reply || undefined, verified);
                  return { continue: live.prompt };
                });
              },
            }),
          ],
        }),
      );

      core.syncPolToolsRegistry(initialAccounting);

      const models = createPolPiModels({
        defaultCostPerMillionMicros: () => {
          let acct = core.fallbackAccounting;
          for (const active of core.activeConversations.values()) {
            acct = active.accounting;
            break;
          }
          const unit = acct.opts.meter.spec.costMicrosPerUnit;
          return unit !== undefined ? Math.round(readMeterNumber(unit) * 1_000_000) : 420_000;
        },
        resolveModelMetadata: (slot) => {
          let acct = core.fallbackAccounting;
          for (const active of core.activeConversations.values()) {
            acct = active.accounting;
            break;
          }
          return modelMetadata(acct.modelForSlot(slot));
        },
        resolveToolParameters: ({ sessionId, toolName }) => {
          const convId = sessionId ? core.providerSessions.get(sessionId) : undefined;
          const active = convId !== undefined ? core.activeConversations.get(convId) : undefined;
          if (!active || !toolName.startsWith("pol_")) return undefined;
          const canonical = core.resolvePolToolName(active.availablePolTools, toolName);
          if (canonical === "skill_save" && active.accounting.sharedSkills(active.session).length > 0) {
            return skillSaveParameters(editorialSkills) as Record<string, unknown>;
          }
          const toolDef = active.availablePolTools.get(canonical);
          return toolDef ? ((asObject(toolDef.parameters) ?? { type: "object", properties: {} }) as Record<string, unknown>) : undefined;
        },
        beforeInvoke: ({ sessionId }) => {
          const convId = sessionId ? core.providerSessions.get(sessionId) : undefined;
          const active = convId !== undefined ? core.activeConversations.get(convId) : undefined;
          if (!active) return;
          const { accounting, session } = active;
          accounting.opts.store.inbox.withRun(session.lease, () => {
            accounting.opts.store.inbox.assertCurrent(session.lease);
            if (accounting.now() >= active.deadlineMs) {
              session.interruption = new AgentInterruption("turn_time");
              throw session.interruption;
            }
            if (session.outputRecovery === "stopped") {
              session.interruption = new AgentInterruption("output");
              throw session.interruption;
            }
            if (session.stepsUsed >= session.stepCap) {
              session.interruption = new AgentInterruption("turn_steps");
              throw session.interruption;
            }
            if (session.tokensUsed >= session.tokenCap) {
              session.interruption = new AgentInterruption("turn_tokens");
              throw session.interruption;
            }
            try {
              accounting.checkBudget(session.asker);
            } catch (err) {
              const intr = serviceInterruption(err);
              if (intr) session.interruption = intr;
              throw intr ?? err;
            }
          });
        },
        invoke: async (req) => {
          const convId = req.sessionId ? core.providerSessions.get(req.sessionId) : undefined;
          const active = convId !== undefined ? core.activeConversations.get(convId) : undefined;
          if (!active) {
            throw new Error("No active Pol agent session is bound to this model request.");
          }
          const { accounting, session } = active;
          const store = accounting.opts.store;
          return store.inbox.withRun(session.lease, async () => {
            store.inbox.assertCurrent(session.lease);

            const progress = toolProgress(req.messages);
            if (progress === "stop") {
              const stopErr =
                session.toolInterruption?.state === "stopped" ? session.toolInterruption : new AgentInterruption("no_progress");
              session.interruption = stopErr;
              throw stopErr;
            }

            const target = accounting.modelForSlot(session.slot);
            const metadata = modelMetadata(target);
            const limit = stepOutputLimit(session, metadata.maxTokens);
            const maxTokens = Math.max(1, Math.min(req.maxTokens || session.defaultStepTokens, limit));
            const think = session.think && !session.outputRecovery && session.thinkingLevel !== "off";

            const uiLang = session.lease && !session.routine ? store.inbox.uiLanguage(session.jobId, session.asker) : undefined;
            const hints: string[] = [];
            if (uiLang) hints.push(`UI language: ${uiLang} (fallback only).`);
            if (progress === "redirect") {
              hints.push(
                "The same tool calls returned the same results twice. Reuse those results and change the next step. If you cannot proceed, state the specific missing input.",
              );
            }
            const injectSystemHints = (msgs: readonly RoutedChatMessage[], extraHint: string): readonly RoutedChatMessage[] =>
              extraHint ? [...msgs, { role: "system", content: extraHint }] : msgs;

            const completionId = `chatcmpl_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
            const userHash = createHash("sha256").update(`${session.city}${session.asker}`).digest("hex").slice(0, 16);
            const baseMessages = hints.length > 0 ? injectSystemHints(req.messages, hints.join("\n")) : req.messages;
            const chatReq: AgentChatRequest = {
              messages: baseMessages,
              slot: session.slot,
              maxTokens,
              think,
              ...(req.tools && req.tools.length > 0 ? { tools: req.tools } : {}),
              ...(session.timeoutMs !== undefined ? { timeoutMs: session.timeoutMs } : {}),
              user: userHash,
              attempt: { group: completionId, reason: "initial" },
              ...(req.onDelta ? { onDelta: req.onDelta } : {}),
            };
            const compression = agentChatPurpose(chatReq) === "compression";

            const commitAnswer = (answer: AgentChatAnswer, willRetry = false): void => {
              if (answer.cut) session.interruption = new AgentInterruption("output");
              else if (!compression) delete session.interruption;
              session.stepsUsed += 1;
              session.model = answer.model;
              const { used, usage } = accounting.recordUsage(session.asker, req.messages, answer);
              session.tokensUsed += used;
              const toolCalls = answer.cut ? [] : normalizeAnswerToolCalls(answer.calls);
              if (!compression) {
                delete active.verifiedEntryId;
                if (!willRetry) {
                  active.pendingStepMeta = {
                    step: session.stepsUsed,
                    model: answer.model,
                    tokens: used,
                    usage,
                    cut: Boolean(answer.cut),
                  };
                }
                if (!answer.cut && toolCalls.length === 0) active.previousReply = answer.text;
                else delete active.previousReply;
              }
              const now = accounting.now();
              store.updateJob(session.jobId, {
                model: answer.model,
                stepsUsed: session.stepsUsed,
                tokensUsed: session.tokensUsed,
                updatedAt: now,
              });
              accounting.opts.clearLiveDraft?.(session.jobId);
            };

            try {
              let answer = await accounting.opts.callModel(session.jobId, chatReq);
              const usage = answer.usage;
              if (answer.cut && usage && !usage.estimated && usage.outputTokens >= limit) {
                const effortOnly =
                  target.model === answer.model &&
                  Boolean(metadata.thinkingLevelMap) &&
                  !answer.calls?.length &&
                  usage.reasoningTokens === usage.outputTokens;
                const cutHint =
                  "The previous response reached the output limit. Its tools did not run. Give one short answer or one small tool call. Split long writes into sections.";
                const extraInput = effortOnly ? 0 : Buffer.byteLength(JSON.stringify({ role: "system", content: cutHint }));
                const canRetry =
                  !session.outputRecovery &&
                  !answer.text.trim() &&
                  !compression &&
                  ((think && Boolean(usage.reasoningTokens)) || Boolean(answer.calls?.length)) &&
                  session.stepsUsed + 1 < session.stepCap &&
                  session.tokensUsed + 2 * (usage.inputTokens + usage.outputTokens) + extraInput <= session.tokenCap &&
                  !session.signal.aborted &&
                  !req.signal?.aborted;
                if (!canRetry) {
                  session.outputRecovery = "stopped";
                } else {
                  commitAnswer(answer, true);
                  store.inbox.assertCurrent(session.lease);
                  accounting.checkBudget(session.asker);
                  session.outputRecovery = "reduced";
                  answer = await accounting.opts.callModel(session.jobId, {
                    ...chatReq,
                    messages: effortOnly ? chatReq.messages : injectSystemHints(req.messages, [...hints, cutHint].join("\n")),
                    think: false,
                    attempt: { group: completionId, reason: "retry" },
                  });
                  if (answer.cut) session.outputRecovery = "stopped";
                }
              }
              commitAnswer(answer);
              if (answer.cut) {
                return { ...answer, calls: [] };
              }
              return answer;
            } catch (err) {
              accounting.opts.clearLiveDraft?.(session.jobId);
              if (err instanceof SandboxCapacityError) {
                active.capacityError = err;
                active.abortTurn(err);
                throw err;
              }
              const intr = modelInterruption(err);
              session.interruption = intr;
              throw intr;
            }
          });
        },
      });

      core.harness = await Harness.open(
        storage,
        {
          models,
          registry,
          now: () => core.currentNow(),
          settings: {
            retry: { enabled: false, maxRetries: 0, baseDelayMs: 100 },
            compaction: {
              enabled: true,
              reserveTokens: 16_384,
              keepRecentTokens: 24_000,
              backgroundTokens: 16_000,
            },
            steeringMode: "one-at-a-time",
            followUpMode: "one-at-a-time",
          },
          env: (target) => {
            const active = core.activeConversations.get(target.conversationId);
            if (!active) return undefined;
            const { session } = active;
            return createSandboxExecutionEnv({
              sandbox: active.sandbox,
              sessionId: session.jobId,
              cwd: target.cwd ?? WORKSPACE_ROOT,
              defaultTimeoutMs: () => active.sandboxTimeoutMs,
              allowNet: () => active.allowNet,
              defaultEnv: () => {
                const citySite =
                  active.allowNet && (session.allowedTools?.has("search_records") ?? true) && session.plugins?.length !== 0
                    ? session.citySite?.trim()
                    : undefined;
                return {
                  ...(citySite ? { POL_CITY: citySite } : { POL_LOCAL: "1" }),
                  ...(session.bot ? { POL_BOT: session.bot } : {}),
                };
              },
            });
          },
        },
        BACKGROUND_CONTEXT,
      );

      return core;
    });
  }

  async destroy(): Promise<void> {
    await this.harness.close(BACKGROUND_CONTEXT).catch(() => undefined);
    await this.codemodeSandbox.close().catch(() => undefined);
  }
}

interface SharedCoreSlot {
  core: DurableHostCore | undefined;
  refs: number;
  chain: Promise<void>;
}

const sharedCoreSlots = new Map<string, SharedCoreSlot>();

async function acquireSharedCore(dbPath: string, accounting: AgentAccounting): Promise<DurableHostCore> {
  let slot = sharedCoreSlots.get(dbPath);
  if (!slot) {
    slot = { core: undefined, refs: 0, chain: Promise.resolve() };
    sharedCoreSlots.set(dbPath, slot);
  }
  slot.refs += 1;
  let result!: DurableHostCore;
  const next = slot.chain.then(async () => {
    if (!slot.core) {
      slot.core = await DurableHostCore.create(accounting, dbPath);
    }
    result = slot.core;
  });
  slot.chain = next.catch(() => undefined);
  await next;
  return result;
}

async function releaseSharedCore(dbPath: string): Promise<void> {
  const slot = sharedCoreSlots.get(dbPath);
  if (!slot) return;
  slot.refs = Math.max(0, slot.refs - 1);
  const next = slot.chain.then(async () => {
    if (slot.refs === 0 && slot.core) {
      const toClose = slot.core;
      slot.core = undefined;
      await toClose.destroy();
      if (slot.refs === 0 && !slot.core) {
        sharedCoreSlots.delete(dbPath);
      }
    }
  });
  slot.chain = next.catch(() => undefined);
  await next;
}

export class PolDurableRunner {
  private readonly accounting: AgentAccounting;
  private readonly dbPath: string | undefined;
  private corePromise: Promise<DurableHostCore> | undefined;
  private coreInstance: DurableHostCore | undefined;
  private closed = false;

  constructor(accounting: AgentAccounting) {
    this.accounting = accounting;
    const root = accounting.opts.store.root;
    this.dbPath = root ? join(root, "agent", "durable.sqlite") : undefined;
  }

  private availablePolTools(session: DurableTurnSession, accounting = this.accounting): ReadonlyMap<string, AgentTool> {
    const { city, asker, owner, bot, holder, cap, plugins, allowedTools } = session;
    if (city !== accounting.opts.city) return new Map();
    const is = session.is ?? accounting.opts.is;
    const captured = accounting.opts.tools.capture({
      city,
      asker,
      owner,
      ...(bot !== undefined ? { bot } : {}),
      ...(holder !== undefined ? { holder } : {}),
      ...(cap !== undefined ? { cap } : {}),
      ...(plugins && { allowedPlugins: plugins }),
      ...(allowedTools && { allowedTools }),
      ...(is && { is, isCoordinator: is(asker, "coordinator") }),
    });
    const filtered = new Map<string, AgentTool>();
    for (const [name, tool] of captured) {
      if (tool.requiresBot && !bot) continue;
      if (CITY_PUBLISH_TOOLS.has(name) && !cap) continue;
      filtered.set(name, tool);
    }
    return filtered;
  }

  private async ensureCore(): Promise<DurableHostCore> {
    if (this.coreInstance) return this.coreInstance;
    if (this.corePromise) return this.corePromise;
    this.corePromise = (async () => {
      const core = this.dbPath
        ? await acquireSharedCore(this.dbPath, this.accounting)
        : await DurableHostCore.create(this.accounting, undefined);
      this.coreInstance = core;
      return core;
    })();
    return this.corePromise;
  }

  private async delegateSubagents(opts: RunDurableTurnOptions, batch: SubagentRequest, signal: AbortSignal) {
    const { session, store } = opts;
    const { recoverSubagents, runSubagents } = await import("./subagents.ts");
    signal.throwIfAborted();
    if (batch.mode === "recover") {
      const path =
        !session.routine && session.lease?.jobId === session.jobId ? store.previousWorkflow(session.lease, session.asker) : undefined;
      if (!path) throw new Error("No interrupted reviews are available for this request.");
      const results = await recoverSubagents(path, signal);
      store.inbox.assertCurrent(session.lease);
      return results;
    }
    const path = store.workflowPath(session.jobId, session.lease?.taskId ?? session.runKey ?? session.jobId, batch, session.lease);
    const budget = Math.floor((session.tokenCap - session.tokensUsed) / (batch.tasks.length + 1));
    return runSubagents(path, batch, signal, async (brief, active) => {
      const check = () => {
        active.throwIfAborted();
        store.inbox.assertCurrent(session.lease);
        if (session.parkedApproval || session.stepsUsed + 1 >= session.stepCap) throw new AgentInterruption("turn_steps");
      };
      check();
      const messages: readonly RoutedChatMessage[] = [
        {
          role: "system",
          content: "Analyze the supplied brief independently. You cannot use tools, publish, approve, or deliver anything.",
        },
        { role: "user", content: `Brief: ${brief}` },
      ];
      const available = Math.min(budget, session.tokenCap - session.tokensUsed) - Buffer.byteLength(JSON.stringify(messages));
      if (available < 1) throw new AgentInterruption("turn_tokens");
      this.accounting.checkBudget(session.asker);
      session.stepsUsed += 1;
      store.updateJob(session.jobId, { stepsUsed: session.stepsUsed, updatedAt: this.accounting.now() });
      const answer = await this.accounting.opts.callModel(session.jobId, {
        messages,
        slot: session.slot,
        think: false,
        purpose: "tool",
        maxTokens: Math.min(2048, session.defaultStepTokens, available),
        user: createHash("sha256").update(`${session.city}${session.asker}`).digest("hex").slice(0, 16),
        onTextDelta: () => undefined,
      });
      const { used } = this.accounting.recordUsage(session.asker, messages, answer);
      session.tokensUsed += used;
      store.inbox.assertCurrent(session.lease);
      store.updateJob(session.jobId, { tokensUsed: session.tokensUsed, updatedAt: this.accounting.now() });
      if (answer.cut || answer.calls?.length || !answer.text.trim() || Buffer.byteLength(answer.text) > 32768 || used > budget) {
        throw new AgentInterruption("output");
      }
      active.throwIfAborted();
      return answer.text.trim();
    });
  }

  private async seedPriorMessages(conv: Conversation, messages: readonly StoredMessage[], context: Context): Promise<void> {
    const now = this.accounting.now();
    await this.accounting.opts.store.inbox.withRun(undefined, () =>
      conv.commit(async (tx) => {
        for (const msg of messages) {
          if (msg.role === "system") continue;
          if (msg.role === "user" && msg.content.trim() !== "") {
            await tx.appendEntry(UserEntry, conv.id, {
              model: [{ role: "user", content: msg.content, timestamp: now }],
            });
          } else if (msg.role === "assistant" && msg.content.trim() !== "") {
            await tx.appendEntry(AssistantEntry, conv.id, {
              model: [
                {
                  role: "assistant",
                  content: [{ type: "text", text: msg.content }],
                  api: "pol-chat",
                  provider: POL_PI_PROVIDER_ID,
                  model: "main",
                  usage: {
                    input: 0,
                    output: 0,
                    cacheRead: 0,
                    cacheWrite: 0,
                    totalTokens: 0,
                    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                  },
                  stopReason: "stop",
                  timestamp: now,
                },
              ],
            });
          }
        }
      }, context),
    );
  }

  async forkCheckpoint(
    targetJobId: string,
    fromJobId: string,
    seq: number,
    fallbackMessages?: readonly StoredMessage[],
  ): Promise<Conversation | undefined> {
    if (this.closed) return undefined;
    const core = await this.ensureCore();
    const { harness } = core;
    const store = this.accounting.opts.store;
    const ckpt = store.getPiCheckpoint(fromJobId, seq);
    if (ckpt) {
      const srcConv = await store.inbox.withRun(undefined, () =>
        harness.conversation(ckpt.conversationId as ConversationId, BACKGROUND_CONTEXT),
      );
      if (srcConv) {
        const forked = await store.inbox.withRun(undefined, () =>
          srcConv.fork(ckpt.entryId as EntryId, { ownership: { kind: "ownerless" } }, BACKGROUND_CONTEXT),
        );
        store.setPiConversation(targetJobId, Number(forked.id));
        return forked;
      }
    }
    if (fallbackMessages) {
      const fresh = await store.inbox.withRun(undefined, () =>
        harness.createConversation({ ownership: { kind: "ownerless" } }, BACKGROUND_CONTEXT),
      );
      await this.seedPriorMessages(fresh, fallbackMessages, BACKGROUND_CONTEXT);
      store.setPiConversation(targetJobId, Number(fresh.id));
      return fresh;
    }
    return undefined;
  }

  async runTurn(opts: RunDurableTurnOptions): Promise<DurableTurnResult> {
    const core = await this.ensureCore();
    const { harness, registry } = core;
    core.syncPolToolsRegistry(opts.accounting);

    const { session, store } = opts;
    const target = opts.accounting.modelForSlot(session.slot);
    const thinkingLevel = resolveThinkingLevel(session, opts.prompt, target, Boolean(store.recap(session.jobId)));
    session.thinkingLevel = thinkingLevel;

    let conv: Conversation | undefined;
    if (opts.forkFrom) {
      conv = await this.forkCheckpoint(session.jobId, opts.forkFrom.jobId, opts.forkFrom.seq, opts.seedMessages);
    }
    if (!conv) {
      const existingId = store.getPiConversation(session.jobId);
      if (existingId !== undefined) {
        conv = await store.inbox.withRun(undefined, () => harness.conversation(existingId as ConversationId, BACKGROUND_CONTEXT));
      }
    }
    if (!conv) {
      conv = await store.inbox.withRun(undefined, () =>
        harness.createConversation({ ownership: { kind: "ownerless" } }, BACKGROUND_CONTEXT),
      );
      if (opts.seedMessages && opts.seedMessages.length > 0) {
        await this.seedPriorMessages(conv, opts.seedMessages, BACKGROUND_CONTEXT);
      }
      store.setPiConversation(session.jobId, Number(conv.id));
    }

    const availablePol = this.availablePolTools(session, opts.accounting);
    const allowedPolNames = new Set<string>();
    for (const name of availablePol.keys()) {
      allowedPolNames.add(name.startsWith("pol_") ? name : `pol_${name}`);
    }
    const allowedAllNames = new Set<string>([...CORE_CODING_TOOL_NAMES, ...allowedPolNames]);
    const regSnap = registry.snapshot();
    const enabledTools = regSnap
      .tools()
      .map((entry) => entry.tool)
      .filter((t) => allowedAllNames.has(t.name));

    const selectedExtensions = regSnap.installed();

    const activeConv = conv;
    const providerSessionId = await store.inbox.withRun(undefined, () =>
      activeConv.commit(async (tx) => {
        const providerDoc = await tx.doc(ProviderDoc, activeConv.id);
        const meta = await tx.doc(PolSessionMetaDoc, activeConv.id);
        meta.city = session.city;
        meta.asker = session.asker;
        meta.owner = session.owner;
        if (session.bot !== undefined) meta.bot = session.bot;
        else delete meta.bot;
        if (session.holder !== undefined) meta.holder = session.holder;
        else delete meta.holder;
        if (session.cap !== undefined) meta.cap = session.cap;
        else delete meta.cap;
        meta.foreground = !session.routine;

        const currentScope = opts.accounting.opts.taint.current(session.jobId);
        if (currentScope.kind === "readers") {
          const taintDraft = await tx.doc(PolTaintDoc, activeConv.id);
          const mapped = scopeToTaintState(currentScope);
          taintDraft.kind = mapped.kind;
          taintDraft.dids = mapped.dids;
          taintDraft.sources = mapped.sources;
        }
        return providerDoc.sessionId;
      }, BACKGROUND_CONTEXT),
    );

    await store.inbox.withRun(undefined, () =>
      activeConv.configure(
        {
          model: { provider: POL_PI_PROVIDER_ID, modelId: session.slot },
          thinkingLevel,
          extensions: selectedExtensions,
          tools: enabledTools,
          instructions: opts.systemPrompt,
          cwd: WORKSPACE_ROOT,
        },
        BACKGROUND_CONTEXT,
      ),
    );

    const children = new AbortController();
    const timeoutController = new AbortController();
    let timedOut = false;
    const timeoutCeilMs = Math.max(1, Math.ceil(opts.timeoutMs));
    const timer = setTimeout(() => {
      timedOut = true;
      timeoutController.abort(new Error("Turn wall time exceeded."));
    }, timeoutCeilMs);
    timer.unref?.();

    const activeCtx: ActiveConversationContext = {
      accounting: opts.accounting,
      session,
      sandbox: opts.sandbox,
      sandboxTimeoutMs: opts.sandboxTimeoutMs,
      deadlineMs: opts.accounting.now() + timeoutCeilMs,
      abortTurn: (err) => children.abort(err),
      allowNet: opts.allowNet !== false,
      executedCalls: new Set(),
      startedCalls: new Set(),
      availablePolTools: availablePol,
    };
    core.activeConversations.set(activeConv.id, activeCtx);
    core.providerSessions.set(providerSessionId, activeConv.id);
    const combinedSignal = AbortSignal.any([session.signal, children.signal, timeoutController.signal]);
    const turnContext = withAbortSignal(combinedSignal, BACKGROUND_CONTEXT);

    let subagentBusy = false;
    session.onSubagents = async (batch) => {
      if (subagentBusy) throw new Error("A subagent batch is already running.");
      subagentBusy = true;
      try {
        return await this.delegateSubagents(opts, batch, combinedSignal);
      } finally {
        subagentBusy = false;
      }
    };

    let observation: Awaited<ReturnType<Harness["observeConversation"]>> | undefined;
    try {
      observation = await store.inbox.withRun(undefined, () => {
        let maxProjectedEntryId = 0;
        return harness
          .observeConversation(
            activeConv.id,
            {
              advance(call) {
                if (call.kind !== "value") return;
                for (const entry of call.value.entries) {
                  const numericId = Number(entry.id);
                  if (numericId <= maxProjectedEntryId) continue;
                  maxProjectedEntryId = numericId;
                  if (!AssistantEntry.is(entry)) continue;
                  const msg = entry.model?.[0];
                  if (msg?.role !== "assistant") continue;
                  store.inbox.withRun(session.lease, () => {
                    if (session.lease && !store.inbox.isCurrent(session.lease)) return;
                    const stepMeta = activeCtx.pendingStepMeta;
                    delete activeCtx.pendingStepMeta;
                    const yieldOutcome = activeCtx.pendingYieldOutcome;
                    delete activeCtx.pendingYieldOutcome;
                    const calls = msg.content.filter((block) => block.type === "toolCall");
                    const rawText = extractAssistantText(msg);
                    const basePayload = {
                      entryId: numericId,
                      step: stepMeta?.step ?? session.stepsUsed,
                      model: stepMeta?.model ?? msg.model,
                      tokens: stepMeta?.tokens ?? 0,
                      ...(stepMeta?.usage ? { usage: stepMeta.usage } : {}),
                    };
                    if (calls.length > 0) {
                      delete activeCtx.verifiedEntryId;
                      store.appendEvent(
                        session.jobId,
                        "assistant",
                        { ...basePayload, text: rawText, calls: calls.length },
                        opts.accounting.now(),
                      );
                      return;
                    }
                    if (msg.stopReason === "length" || stepMeta?.cut) {
                      delete activeCtx.verifiedEntryId;
                      store.appendEvent(
                        session.jobId,
                        "assistant",
                        { ...basePayload, text: rawText, calls: 0, awaitingVerification: true },
                        opts.accounting.now(),
                      );
                      return;
                    }
                    if (yieldOutcome?.ok) {
                      activeCtx.verifiedEntryId = numericId;
                      store.appendEvent(
                        session.jobId,
                        "assistant",
                        { ...basePayload, text: yieldOutcome.text, calls: 0, verified: true },
                        opts.accounting.now(),
                      );
                      return;
                    }
                    delete activeCtx.verifiedEntryId;
                  });
                }
              },
              end() {},
            },
            BACKGROUND_CONTEXT,
          )
          .then((obs) => {
            maxProjectedEntryId = Number(obs.value.entries.at(-1)?.id ?? 0);
            return obs;
          });
      });

      const submission = await store.inbox.withRun(undefined, () =>
        activeConv.submit(
          {
            type: "input",
            content: opts.prompt,
          },
          turnContext,
        ),
      );
      let settled: Awaited<ReturnType<typeof submission.wait>> | undefined;
      try {
        settled = await store.inbox.withRun(undefined, () => submission.wait(turnContext));
      } catch (err) {
        await store.inbox.withRun(undefined, () => activeConv.abort(BACKGROUND_CONTEXT, { background: true })).catch(() => undefined);
        if (activeCtx.capacityError) {
          throw activeCtx.capacityError;
        }
        if (timedOut && !session.signal.aborted) {
          session.interruption ??= new AgentInterruption("turn_time");
        } else if (session.signal.aborted) {
          throw err;
        } else {
          session.interruption ??= new AgentInterruption("aborted");
        }
      }

      if (activeCtx.capacityError) {
        throw activeCtx.capacityError;
      }

      store.inbox.assertCurrent(session.lease);
      const ctxView = await store.inbox.withRun(undefined, () => activeConv.context(BACKGROUND_CONTEXT));
      const latestEntryId = ctxView.entries.at(-1)?.id;
      const lastAssistant = [...ctxView.messages].reverse().find((m): m is AssistantMessage => m.role === "assistant");
      const text = extractAssistantText(lastAssistant);

      if (session.parkedApproval) {
        return {
          text,
          stepsUsed: session.stepsUsed,
          tokensUsed: session.tokensUsed,
          ...(session.model ? { model: session.model } : {}),
          parkedApproval: session.parkedApproval,
          conversationId: Number(activeConv.id),
          ...(latestEntryId !== undefined ? { latestEntryId: Number(latestEntryId) } : {}),
        };
      }

      let failure = session.interruption;
      if (timedOut) failure ??= new AgentInterruption("turn_time");
      if (!failure && lastAssistant?.stopReason === "length") failure = new AgentInterruption("output");
      if (!failure && lastAssistant?.stopReason === "aborted") failure = new AgentInterruption("aborted");
      if (!failure && settled?.status === "unanswered") {
        const liveSnap = await store.inbox.withRun(undefined, () => harness.snapshot(LiveDoc, activeConv.id, BACKGROUND_CONTEXT));
        if (liveSnap?.runFailure?.reason === "turn_limit") {
          failure = new AgentInterruption("turn_steps");
        } else {
          failure = session.toolInterruption ?? new AgentInterruption("incomplete");
        }
      }
      if (!failure && (!text || (lastAssistant?.stopReason && lastAssistant.stopReason !== "stop"))) {
        failure = session.toolInterruption ?? new AgentInterruption("incomplete");
      }

      return {
        text: failure ? "" : text,
        stepsUsed: session.stepsUsed,
        tokensUsed: session.tokensUsed,
        ...(session.model ? { model: session.model } : {}),
        ...(failure ? { interruption: failure, error: failure.message } : {}),
        conversationId: Number(activeConv.id),
        ...(latestEntryId !== undefined ? { latestEntryId: Number(latestEntryId) } : {}),
        ...(activeCtx.verifiedEntryId !== undefined ? { verifiedEntryId: activeCtx.verifiedEntryId } : {}),
      };
    } finally {
      observation?.detach();
      clearTimeout(timer);
      delete session.onSubagents;
      children.abort();
      core.activeConversations.delete(activeConv.id);
      core.providerSessions.delete(providerSessionId);
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const core = this.coreInstance ?? (this.corePromise ? await this.corePromise.catch(() => undefined) : undefined);
    if (!core) return;
    if (this.dbPath) {
      await releaseSharedCore(this.dbPath);
    } else {
      await core.destroy();
    }
  }
}
