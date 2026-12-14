import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Storage } from "@pol/host";
import {
  AI_QUERYABLE_PLUGINS,
  type AiBilling,
  type AiBudget,
  type AiSlot,
  asArray,
  asObject,
  type Meter,
  type ModelTarget,
  type ModelUsage,
  meterChat,
  modelMetadata,
  type RoutedChatMessage,
  readMeterNumber,
  SvcFailure,
} from "@pol/svc-kit";
import { Cid } from "@pol/zu";
import {
  archiveReading,
  BOT_SKILL_DIR,
  type BotSkill,
  buildBotMemoryFiles,
  CLEAR_BOT_SKILLS,
  skillProposal,
  skillSaveParameters,
  stageBotMemory,
} from "./bot-skills.ts";
import { editorialSkills } from "./editorial-skills.ts";
import type { LiveInput, RunLease } from "./inbox.ts";
import { AgentInterruption, modelInterruption, serviceInterruption, toolInterruption } from "./interruption.ts";
import type { AgentChatAnswer, AgentChatRequest } from "./loop.ts";
import { PI_IMAGE_CONTEXT, PI_LIVE_INPUT, PI_LIVE_PROGRESS } from "./pi-input.ts";
import { PI_OUTPUT_FILTER, PI_TOOL_PREVIEW } from "./pi-output.ts";
import { PluginAgentTool } from "./plugin-tools.ts";
import { toolProgress } from "./progress.ts";
import { PublicationApproval } from "./receipts.ts";
import type { SandboxBackend, SandboxStagedFile } from "./sandbox.ts";
import type { AgentStore, DeliverableItem, OwnerQuestion, PendingApproval, PlanStepItem, StoredMessage } from "./store.ts";
import type { SubagentRequest } from "./subagents.ts";
import { type SessionTaintTracker, TaintFlowError } from "./taint.ts";
import { searchIndex } from "./tool-results.ts";
import {
  type AgentTool,
  buildProposedDraft,
  checkToolDestinationFlow,
  createBuiltinTools,
  ToolRegistry,
  type ToolRunContext,
} from "./tools.ts";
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

export const AGENT_GATE_MOUNT_PATH = "pol-agent-gate/";
export const AGENT_GATE_METHODS = ["GET", "POST"] as const;

const MAX_GATE_BODY_BYTES = 4 * 1024 * 1024;
const GATE_DRAFT_THROTTLE_MS = 80;

export interface GateRunSession {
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
  readonly passCredentialJson?: string;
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
  offeredInput?: LiveInput;
  previousReply?: string;
  readonly verifyReply?: (reply: string) => boolean;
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

export function agentChatPurpose(req: AgentChatRequest): string {
  const system = req.messages.find((m) => m.role === "system")?.content;
  if (!req.tools?.length && system?.startsWith("You are a context summarization assistant.")) return "compression";
  if (req.messages.some((m) => m.images?.length)) return "vision";
  return req.slot === "writing" ? "writing" : "chat";
}

function stepOutputLimit(session: GateRunSession, modelLimit = Infinity): number {
  return Math.max(1, Math.min(session.defaultStepTokens, modelLimit, session.tokenCap - session.tokensUsed));
}

export function agentBilling(
  opts: Pick<AgentGateOptions, "ledger" | "meter">,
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

export interface AgentGateOptions {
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

interface TokenEntry {
  readonly answerOnly?: (req: Request) => Promise<Response>;
  readonly tokenDigest: Buffer;
  readonly tokenLength: number;
  readonly session: GateRunSession;
}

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

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function openAiError(status: number, message: string, type = "invalid_request_error"): Response {
  return jsonResponse(status, {
    error: {
      message,
      type,
    },
  });
}

function extractBearer(header: string | null): string | undefined {
  if (!header) return undefined;
  const m = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return m?.[1];
}

function flattenContent(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (!Array.isArray(raw)) return "";
  const parts: string[] = [];
  for (const item of raw) {
    const obj = asObject(item);
    if (obj && obj.type === "text" && typeof obj.text === "string") {
      parts.push(obj.text);
    } else if (typeof item === "string") {
      parts.push(item);
    }
  }
  return parts.join("\n");
}

function parseIncomingMessages(raw: unknown): RoutedChatMessage[] {
  const arr = asArray(raw);
  if (!arr) return [];
  const out: RoutedChatMessage[] = [];
  for (const item of arr) {
    const obj = asObject(item);
    if (!obj || typeof obj.role !== "string") continue;
    const content = flattenContent(obj.content);
    const images = (asArray(obj.content) ?? []).flatMap((item) => {
      const block = asObject(item);
      if (block?.type !== "image_url") return [];
      const url = asObject(block.image_url)?.url;
      if (typeof url !== "string" || !/^data:image\/(png|jpeg|gif|webp);base64,[a-zA-Z0-9+/]+=*$/.test(url))
        throw new GateHttpError(400, "Images must be supplied as inline data.");
      return [url];
    });
    const toolCalls = asArray(obj.tool_calls);
    const toolCallId = typeof obj.tool_call_id === "string" ? obj.tool_call_id : undefined;
    out.push({
      role: obj.role,
      content,
      ...(images.length ? { images } : {}),
      ...(toolCalls && toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      ...(toolCallId !== undefined ? { tool_call_id: toolCallId } : {}),
    });
  }
  return out;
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

function openAiUsage(
  usage?: Pick<ModelUsage, "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens" | "reasoningTokens">,
) {
  const prompt = usage?.inputTokens ?? 0;
  const completion = usage?.outputTokens ?? 0;
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    ...(usage?.reasoningTokens !== undefined ? { completion_tokens_details: { reasoning_tokens: usage.reasoningTokens } } : {}),
    total_tokens: prompt + completion,
    prompt_tokens_details: { cached_tokens: usage?.cacheReadTokens ?? 0, cache_write_tokens: usage?.cacheWriteTokens ?? 0 },
  };
}

function buildOpenAiSseResponse(opts: {
  readonly id: string;
  readonly created: number;
  readonly model: string;
  readonly text: string;
  readonly toolCalls: ReturnType<typeof normalizeAnswerToolCalls>;
  readonly finishReason: "stop" | "tool_calls" | "length";
  readonly usage: ReturnType<typeof openAiUsage>;
}): Response {
  const frames: string[] = [];
  const pushChunk = (delta: Record<string, unknown>, finishReason: string | null, includeUsage = false): void => {
    const payload: Record<string, unknown> = {
      id: opts.id,
      object: "chat.completion.chunk",
      created: opts.created,
      model: opts.model,
      choices: [
        {
          index: 0,
          delta,
          finish_reason: finishReason,
        },
      ],
      ...(includeUsage ? { usage: opts.usage } : {}),
    };
    frames.push(`data: ${JSON.stringify(payload)}\n\n`);
  };

  pushChunk({ role: "assistant", ...(opts.text ? { content: opts.text } : {}) }, null);
  if (opts.toolCalls.length > 0) {
    pushChunk(
      {
        tool_calls: opts.toolCalls.map((tc, index) => ({
          index,
          id: tc.id,
          type: "function",
          function: {
            name: tc.function.name,
            arguments: tc.function.arguments,
          },
        })),
      },
      null,
    );
  }
  pushChunk({}, opts.finishReason, true);
  frames.push("data: [DONE]\n\n");

  return new Response(frames.join(""), {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-store",
      connection: "keep-alive",
    },
  });
}

async function readJsonBody(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (Buffer.byteLength(text, "utf8") > MAX_GATE_BODY_BYTES) {
    throw new GateHttpError(413, "request payload exceeds gate limit");
  }
  if (!text.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new GateHttpError(400, "request body must be valid JSON");
  }
  const obj = asObject(parsed);
  if (!obj) throw new GateHttpError(400, "request body must be a JSON object");
  return obj;
}

async function readBinaryBody(req: Request, maxBytes: number): Promise<Uint8Array> {
  const buf = new Uint8Array(await req.arrayBuffer());
  if (buf.byteLength > maxBytes) {
    throw new GateHttpError(413, "binary payload exceeds gate transfer limit");
  }
  return buf;
}

class GateHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function normalizeRestPath(reqUrl: string, rest?: string): string {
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

export class AgentGate {
  private readonly opts: AgentGateOptions;
  private readonly captures = new WeakMap<GateRunSession, ReadonlyMap<string, AgentTool>>();
  private readonly liveProgress = new WeakMap<GateRunSession, { readonly calls: Set<string>; readonly results: Set<string> }>();
  private readonly memoryWrites = new Map<string, Promise<boolean>>();
  private readonly tokens = new Map<string, TokenEntry>();
  private readonly transfers = new Map<string, TransferEntry>();
  private readonly ownerExternalizedCids = new Map<string, Set<string>>();
  private readonly now: () => number;

  constructor(opts: AgentGateOptions) {
    this.opts = opts;
    this.now = opts.now ?? Date.now;
  }

  private progressState(session: GateRunSession) {
    let state = this.liveProgress.get(session);
    if (!state) {
      state = { calls: new Set(), results: new Set() };
      this.liveProgress.set(session, state);
    }
    return state;
  }

  liveProgressFor(session: GateRunSession): { readonly calls: ReadonlySet<string>; readonly results: ReadonlySet<string> } | undefined {
    return this.liveProgress.get(session);
  }

  modelForSlot(slot: AiSlot): ModelTarget {
    return this.opts.modelForSlot?.(slot) ?? this.opts.hub?.aiChain(slot)[0] ?? { provider: "pol", model: "pol-routed" };
  }

  private sharedSkills({ bot, owner, allowedTools }: Pick<GateRunSession, "bot" | "owner" | "allowedTools">): readonly BotSkill[] {
    return bot && owner === this.opts.city && allowedTools?.has("event_materials") && allowedTools.has("deliver_draft")
      ? editorialSkills
      : [];
  }

  private availableTools(session: GateRunSession, allowedTools = session.allowedTools): ReadonlyMap<string, AgentTool> {
    const { city, asker, owner, plugins } = session;
    if (city !== this.opts.city) return new Map();
    const is = session.is ?? this.opts.is;
    const current = this.opts.tools.capture({
      city,
      asker,
      owner,
      ...(plugins && { allowedPlugins: plugins }),
      ...(allowedTools && { allowedTools }),
      ...(is && { is, isCoordinator: is(asker, "coordinator") }),
    });
    const staged = this.captures.get(session);
    if (!staged) {
      this.captures.set(session, current);
      return current;
    }
    return new Map([...current].filter(([name, tool]) => staged.get(name) === tool));
  }

  bridgeSource(session: GateRunSession): string {
    return renderPiBridge(this.availableTools(session), { sharedSkills: this.sharedSkills(session) });
  }

  async stageBotMemory(
    sandbox: SandboxBackend,
    session: Pick<GateRunSession, "jobId" | "owner" | "bot" | "signal" | "allowedTools" | "plugins">,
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

  async stagePiWorkspace(
    sandbox: SandboxBackend,
    session: Pick<GateRunSession, "jobId" | "owner" | "bot" | "signal" | "allowedTools" | "plugins">,
    bridgeFiles: readonly SandboxStagedFile[],
    timeoutMs: number,
    allowNet?: boolean,
  ): Promise<boolean> {
    const stageFiles = sandbox.stageFiles?.bind(sandbox);
    if (!sandbox.supportsClearDirs || !stageFiles) {
      const hasBotSkills = await this.stageBotMemory(sandbox, session, timeoutMs, allowNet);
      if (stageFiles) {
        await stageFiles(session.jobId, bridgeFiles, timeoutMs, session.signal, allowNet);
      } else {
        for (const file of bridgeFiles) {
          const b64 = Buffer.from(file.bytes).toString("base64");
          await sandbox.exec({
            language: "sh",
            code: `mkdir -p "/workspace/$(dirname '${file.path}')" && printf %s '${b64}' | base64 -d > "/workspace/${file.path}"`,
            timeoutMs,
            signal: session.signal,
            sessionId: session.jobId,
            cwd: "/workspace",
            ...(allowNet === false ? { allowNet: false } : {}),
          });
        }
      }
      return hasBotSkills;
    }

    const { jobId, owner, bot, signal } = session;
    if (!bot) {
      const [first, ...rest] = bridgeFiles;
      const tagged = first ? [{ ...first, clearDirs: [BOT_SKILL_DIR] }, ...rest] : [];
      await stageFiles(jobId, tagged, timeoutMs, signal, allowNet);
      return false;
    }

    const write = async (): Promise<boolean> => {
      const recap = this.opts.store.recap(jobId);
      const skills = recap ? editorialSkills : this.sharedSkills(session);
      const archive = !recap && session.allowedTools?.has("search_records") && (!session.plugins || session.plugins.includes("archive"));
      const sessionIsTainted = allowNet === false || this.opts.taint.current(jobId).kind === "readers";
      const allMemories = recap ? [] : this.opts.store.listMemories(this.opts.city, owner, bot);
      const visibleMemories = sessionIsTainted ? allMemories : allMemories.filter((m) => !m.tainted);
      const memoryStage = buildBotMemoryFiles(visibleMemories, archive ? [...skills, archiveReading] : skills);
      await stageFiles(jobId, [...memoryStage.files, ...bridgeFiles], timeoutMs, signal, allowNet);
      return memoryStage.hasBotSkills;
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

  issueToken(session: GateRunSession, answerOnly?: TokenEntry["answerOnly"]): string {
    if (!answerOnly && !this.captures.has(session)) this.availableTools(session);
    const token = `pgt_${randomBytes(32).toString("base64url")}`;
    const entryId = randomUUID();
    this.tokens.set(entryId, {
      ...(answerOnly ? { answerOnly } : {}),
      tokenDigest: createHash("sha256").update(token).digest(),
      tokenLength: token.length,
      session,
    });
    return token;
  }

  revokeToken(token: string): void {
    const digest = createHash("sha256").update(token).digest();
    for (const [entryId, entry] of this.tokens) {
      if (timingSafeEqual(digest, entry.tokenDigest) && token.length === entry.tokenLength) {
        this.tokens.delete(entryId);
      }
    }
    for (const [entryId, entry] of this.transfers) {
      if (timingSafeEqual(digest, entry.tokenDigest) && token.length === entry.tokenLength) {
        this.transfers.delete(entryId);
      }
    }
  }

  revokeJob(jobId: string): void {
    for (const [entryId, entry] of this.tokens) {
      if (entry.session.jobId === jobId) {
        this.tokens.delete(entryId);
      }
    }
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
    const candidate = extractBearer(req.headers.get("authorization"));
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
        if (!entry.archive) return openAiError(404, "workspace archive is unavailable", "not_found_error");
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
          return openAiError(403, "blob is not referenced by this checkpoint", "permission_error");
        }
        let cid: Cid;
        try {
          cid = Cid.parse(rawCid);
        } catch {
          return openAiError(400, "invalid blob cid");
        }
        const access = inspectHostBlobAccess(this.opts.storage, entry.asker, entry.owner, cid);
        if (access.deniedByForeignRecord) {
          return openAiError(403, "blob belongs to another user's private record", "permission_error");
        }
        const bytes = readHostBlobBytes(this.opts.storage, cid);
        if (!bytes) {
          return openAiError(404, "blob not found", "not_found_error");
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
      return openAiError(404, `unknown pull endpoint: ${subpath}`, "not_found_error");
    }

    if (req.method === "POST" && subpath === "transfer/check") {
      const body = await readJsonBody(req);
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
      return jsonResponse(200, { ok: true, files: out });
    }

    if (req.method === "POST" && subpath === "transfer/blob") {
      const bytes = await readBinaryBody(req, MAX_WORKSPACE_TRANSFER_BYTES);
      const expectedSha = req.headers.get("x-pol-sha256")?.trim().toLowerCase();
      const actualSha = sha256HexOf(bytes);
      if (!expectedSha || actualSha !== expectedSha) {
        return openAiError(400, "uploaded blob SHA-256 mismatch");
      }
      const kept = this.opts.keepBlob
        ? await this.opts.keepBlob(bytes, "application/octet-stream")
        : this.opts.storage
          ? writeFallbackHostBlob(this.opts.storage, bytes)
          : { cid: rawCidFromSha256Hex(actualSha).toString(), size: bytes.byteLength };
      this.rememberOwnerCid(entry.owner, kept.cid);
      return jsonResponse(200, { ok: true, cid: kept.cid, size: kept.size });
    }

    if (req.method === "POST" && subpath === "transfer/archive") {
      const bytes = await readBinaryBody(req, MAX_WORKSPACE_TRANSFER_BYTES);
      const expectedSha = req.headers.get("x-pol-sha256")?.trim().toLowerCase();
      const actualSha = sha256HexOf(bytes);
      if (!expectedSha || actualSha !== expectedSha) {
        return openAiError(400, "uploaded archive SHA-256 mismatch");
      }
      entry.archive = bytes;
      return jsonResponse(200, { ok: true, bytes: bytes.byteLength });
    }

    return openAiError(404, `unknown push endpoint: ${subpath}`, "not_found_error");
  }

  route(): {
    readonly path: string;
    readonly methods: readonly string[];
    handle(req: Request, rest: string): Promise<Response>;
  } {
    return {
      path: AGENT_GATE_MOUNT_PATH,
      methods: AGENT_GATE_METHODS,
      handle: (req, rest) => this.handle(req, rest),
    };
  }

  private authenticate(req: Request): TokenEntry | undefined {
    const candidate = extractBearer(req.headers.get("authorization"));
    if (!candidate) return undefined;
    const candidateDigest = createHash("sha256").update(candidate).digest();
    let matched: TokenEntry | undefined;
    for (const entry of this.tokens.values()) {
      const digestEqual = timingSafeEqual(candidateDigest, entry.tokenDigest);
      if (digestEqual && candidate.length === entry.tokenLength) {
        matched = entry;
      }
    }
    if (!matched || matched.session.signal.aborted) return undefined;
    if (matched.session.lease && !this.opts.store.inbox.isCurrent(matched.session.lease)) return undefined;
    return matched;
  }

  async handle(req: Request, rest?: string): Promise<Response> {
    const subpath = normalizeRestPath(req.url, rest);
    if (subpath === "transfer" || subpath.startsWith("transfer/")) {
      const transfer = this.authenticateTransfer(req);
      if (!transfer) {
        return openAiError(401, "invalid or expired workspace transfer token", "authentication_error");
      }
      try {
        return await this.handleTransfer(req, subpath, transfer);
      } catch (err) {
        if (err instanceof GateHttpError) return openAiError(err.status, err.message);
        return openAiError(400, err instanceof Error ? err.message : "workspace transfer failed");
      }
    }

    const token = this.authenticate(req);
    if (!token) {
      return openAiError(401, "invalid or expired job gate token", "authentication_error");
    }

    const { session, answerOnly } = token;
    try {
      if (answerOnly) {
        if (req.method !== "POST" || subpath !== "v1/chat/completions") return openAiError(403, "Subagents cannot use tools.");
        return await this.opts.store.inbox.withRun(session.lease, () => answerOnly(req));
      }
      if (req.method === "GET" && subpath === "v1/models") {
        return jsonResponse(200, {
          object: "list",
          data: [{ id: this.modelForSlot(session.slot).model, object: "model", created: 0, owned_by: "pol" }],
        });
      }
      if (req.method === "POST" && subpath === "v1/chat/completions") {
        return await this.opts.store.inbox.withRun(session.lease, () => this.handleChatCompletions(req, session));
      }
      if (req.method === "POST" && subpath === "inputs") {
        const ready =
          !session.routine &&
          !session.parkedApproval &&
          !session.interruption &&
          session.stepsUsed < session.stepCap &&
          session.tokensUsed < session.tokenCap;
        const input =
          ready && session.lease?.jobId === session.jobId ? this.opts.store.inbox.nextLive(session.lease, session.asker) : undefined;
        if (input?.deliverAs === "followUp" && session.previousReply === undefined) return jsonResponse(200, { input: null });
        if (input) session.offeredInput = input;
        return jsonResponse(200, { input: input ?? null });
      }
      if (req.method === "POST" && subpath === "progress") {
        return await this.opts.store.inbox.withRun(session.lease, () => this.handleProgress(req, session));
      }
      if (req.method === "POST" && subpath === "rpc") {
        return await this.opts.store.inbox.withRun(session.lease, () => this.handleRpc(req, session));
      }
      return openAiError(404, `unknown gate endpoint: ${subpath}`, "not_found_error");
    } catch (err) {
      if (err instanceof GateHttpError) return openAiError(err.status, err.message);
      if (answerOnly) return openAiError(500, modelInterruption(err).message);
      if (subpath === "v1/chat/completions") {
        const failure = modelInterruption(err);
        session.interruption = failure;
        if (failure.kind === "output" || failure.kind === "no_progress" || failure.kind === "turn_steps" || failure.kind === "turn_tokens")
          return openAiError(403, failure.message, "agent_limit_error");
        if (failure.kind === "context") return openAiError(400, "Context length exceeded.", "context_length_exceeded");
        if (failure.state === "stopped") return openAiError(403, failure.message, "insufficient_quota");
        return openAiError(500, failure.message, "server_error");
      }
      return openAiError(500, (serviceInterruption(err) ?? new AgentInterruption("tool")).message, "server_error");
    }
  }

  private async handleChatCompletions(req: Request, session: GateRunSession): Promise<Response> {
    const body = await readJsonBody(req);
    this.opts.store.inbox.assertCurrent();
    const stream = body.stream === true;
    const nowEpochSec = Math.floor(this.now() / 1000);
    const completionId = `chatcmpl_${randomUUID().replace(/-/g, "").slice(0, 16)}`;

    if (session.parkedApproval) {
      const parkedModel = session.model ?? "pol-routed";
      const parkedText = "Paused waiting for owner input.";
      if (stream) {
        return buildOpenAiSseResponse({
          id: completionId,
          created: nowEpochSec,
          model: parkedModel,
          text: parkedText,
          toolCalls: [],
          finishReason: "stop",
          usage: openAiUsage(),
        });
      }
      return jsonResponse(200, {
        id: completionId,
        object: "chat.completion",
        created: nowEpochSec,
        model: parkedModel,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: parkedText },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      });
    }

    if (session.outputRecovery === "stopped") throw new AgentInterruption("output");
    if (session.stepsUsed >= session.stepCap) throw new AgentInterruption("turn_steps");
    if (session.tokensUsed >= session.tokenCap) throw new AgentInterruption("turn_tokens");
    this.checkBudget(session.asker);

    const messages = parseIncomingMessages(body.messages);
    if (messages.length === 0) {
      return openAiError(400, "messages must be a non-empty array");
    }
    const progress = toolProgress(messages);
    if (progress === "stop")
      throw session.toolInterruption?.state === "stopped" ? session.toolInterruption : new AgentInterruption("no_progress");
    const available = this.availableTools(session);
    const rawTools = asArray(body.tools)?.filter((tool) => isToolOfferedToSession(tool, available));
    const requestedMax =
      typeof body.max_completion_tokens === "number" && Number.isFinite(body.max_completion_tokens)
        ? Math.trunc(body.max_completion_tokens)
        : typeof body.max_tokens === "number" && Number.isFinite(body.max_tokens)
          ? Math.trunc(body.max_tokens)
          : session.defaultStepTokens;
    const target = this.modelForSlot(session.slot);
    const metadata = modelMetadata(target);
    const limit = stepOutputLimit(session, metadata.maxTokens);
    const maxTokens = Math.max(1, Math.min(requestedMax, limit));
    const think =
      session.think &&
      !session.outputRecovery &&
      body.reasoning_effort !== "none" &&
      body.reasoning_effort !== "off" &&
      asObject(body.thinking)?.type !== "disabled";

    const offered = session.offeredInput;
    const latest = messages.at(-1);
    if (offered && session.lease && latest?.role === "user" && latest.content === offered.prompt) {
      const prev = session.previousReply;
      const verified = Boolean(prev?.trim() && session.verifyReply?.(prev));
      this.opts.store.inbox.dispatchLive(session.lease, session.asker, offered);
      delete session.offeredInput;
      delete session.previousReply;
      session.onInput?.(offered.prompt, prev, verified);
    }
    const uiLang = session.lease && !session.routine ? this.opts.store.inbox.uiLanguage(session.jobId, session.asker) : undefined;
    const hints: string[] = [];
    if (uiLang) hints.push(`UI language: ${uiLang} (fallback only).`);
    if (progress === "redirect") {
      hints.push(
        "The same tool calls returned the same results twice. Reuse those results and change the next step. If you cannot proceed, state the specific missing input.",
      );
    }
    const withHint = (hint: string): RoutedChatMessage[] => [...messages, { role: "system", content: hint }];
    const userHash = createHash("sha256").update(`${session.city}${session.asker}`).digest("hex").slice(0, 16);
    const request: AgentChatRequest = {
      messages: hints.length ? withHint(hints.join("\n")) : messages,
      slot: session.slot,
      maxTokens,
      think,
      ...(rawTools?.length ? { tools: rawTools } : {}),
      user: userHash,
      attempt: { group: completionId, reason: "initial" },
    };
    const compression = agentChatPurpose(request) === "compression";
    const commitAnswer = (answer: AgentChatAnswer) => {
      if (answer.cut) session.interruption = new AgentInterruption("output");
      else if (!compression) delete session.interruption;
      session.stepsUsed += 1;
      session.model = answer.model;
      const { used, usage } = this.recordUsage(session.asker, messages, answer);
      session.tokensUsed += used;

      const toolCalls = answer.cut ? [] : normalizeAnswerToolCalls(answer.calls);
      if (!compression) {
        if (!answer.cut && toolCalls.length === 0) session.previousReply = answer.text;
        else delete session.previousReply;
      }
      const now = this.now();
      const explicitGoal = session.lease ? this.opts.store.receipts.evidence(session.lease).goal.kind !== "answer" : false;
      const awaitingVerification = Boolean(
        session.lease && toolCalls.length === 0 && (this.opts.store.recap(session.jobId) || explicitGoal),
      );
      this.opts.store.appendEvent(
        session.jobId,
        "assistant",
        {
          step: session.stepsUsed,
          text: answer.text,
          model: answer.model,
          tokens: used,
          usage,
          calls: toolCalls.length,
          ...(awaitingVerification ? { awaitingVerification: true } : {}),
        },
        now,
      );
      this.opts.store.updateJob(session.jobId, {
        model: answer.model,
        stepsUsed: session.stepsUsed,
        tokensUsed: session.tokensUsed,
        updatedAt: now,
      });
      this.opts.clearLiveDraft?.(session.jobId);
      const finishReason: "stop" | "tool_calls" | "length" = answer.cut ? "length" : toolCalls.length > 0 ? "tool_calls" : "stop";
      return { usage: openAiUsage(usage), toolCalls, finishReason };
    };

    let sentRoleFrame = false;
    const complete = async (onDelta?: (delta: string) => void) => {
      const initial = onDelta ? { ...request, onDelta } : request;
      const answer = await this.opts.callModel(session.jobId, initial);
      const usage = answer.usage;
      if (!answer.cut || !usage || usage.estimated || usage.outputTokens < limit) return answer;
      const effortOnly =
        target.model === answer.model && metadata.thinkingLevelMap && !answer.calls?.length && usage.reasoningTokens === usage.outputTokens;
      const hint =
        "The previous response reached the output limit. Its tools did not run. Give one short answer or one small tool call. Split long writes into sections.";
      const extraInput = effortOnly ? 0 : Buffer.byteLength(JSON.stringify({ role: "system", content: hint }));
      const retry =
        !session.outputRecovery &&
        !sentRoleFrame &&
        !answer.text.trim() &&
        !compression &&
        ((think && !!usage.reasoningTokens) || !!answer.calls?.length) &&
        session.stepsUsed + 1 < session.stepCap &&
        session.tokensUsed + 2 * (usage.inputTokens + usage.outputTokens) + extraInput <= session.tokenCap &&
        !session.signal.aborted &&
        !req.signal.aborted;
      if (!retry) {
        session.outputRecovery = "stopped";
        return answer;
      }
      commitAnswer(answer);
      this.opts.store.inbox.assertCurrent(session.lease);
      this.checkBudget(session.asker);
      session.outputRecovery = "reduced";
      const recovered = await this.opts.callModel(session.jobId, {
        ...initial,
        messages: effortOnly ? request.messages : withHint([...hints, hint].join("\n")),
        think: false,
        attempt: { group: completionId, reason: "retry" },
      });
      if (recovered.cut) session.outputRecovery = "stopped";
      return recovered;
    };

    if (!stream) {
      let answer: AgentChatAnswer;
      try {
        answer = await complete();
      } catch (err) {
        this.opts.clearLiveDraft?.(session.jobId);
        throw err;
      }
      const { usage, toolCalls, finishReason } = commitAnswer(answer);
      return jsonResponse(200, {
        id: completionId,
        object: "chat.completion",
        created: nowEpochSec,
        model: answer.model,
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: answer.text,
              ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
            },
            finish_reason: finishReason,
          },
        ],
        usage,
      });
    }

    const encoder = new TextEncoder();
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
    const sseStream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
      },
    });
    let chunkModel = session.model ?? (typeof body.model === "string" && body.model.trim() !== "" ? body.model.trim() : "pol-routed");
    let accumulatedDraft = "";
    let lastDraftFlushAt = 0;
    let draftTimer: ReturnType<typeof setTimeout> | undefined;
    let draftFinished = false;

    const flushGateDraft = (): void => {
      if (draftTimer !== undefined) {
        clearTimeout(draftTimer);
        draftTimer = undefined;
      }
      if (draftFinished || !accumulatedDraft || !this.opts.setLiveDraft) return;
      lastDraftFlushAt = Date.now();
      this.opts.setLiveDraft(session.jobId, accumulatedDraft);
    };

    const cleanupGateDraft = (): void => {
      draftFinished = true;
      if (draftTimer !== undefined) {
        clearTimeout(draftTimer);
        draftTimer = undefined;
      }
    };

    const enqueueChunk = (delta: Record<string, unknown>, finishReason: string | null, usage?: ReturnType<typeof openAiUsage>): void => {
      const payload: Record<string, unknown> = {
        id: completionId,
        object: "chat.completion.chunk",
        created: nowEpochSec,
        model: chunkModel,
        choices: [
          {
            index: 0,
            delta,
            finish_reason: finishReason,
          },
        ],
        ...(usage ? { usage } : {}),
      };
      streamController?.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
    };

    type FirstActivity = { readonly mode: "streaming" } | { readonly mode: "completed"; readonly answer: AgentChatAnswer };

    let settledFirst = false;
    let resolveFirst!: (val: FirstActivity) => void;
    let rejectFirst!: (reason: unknown) => void;
    const firstActivity = new Promise<FirstActivity>((resolve, reject) => {
      resolveFirst = resolve;
      rejectFirst = reject;
    });

    const onDelta = (delta: string): void => {
      if (!delta) return;
      accumulatedDraft += delta;
      if (this.opts.setLiveDraft) {
        const nowMs = Date.now();
        const elapsed = nowMs - lastDraftFlushAt;
        if (lastDraftFlushAt === 0 || elapsed >= GATE_DRAFT_THROTTLE_MS) {
          flushGateDraft();
        } else if (draftTimer === undefined) {
          draftTimer = setTimeout(flushGateDraft, GATE_DRAFT_THROTTLE_MS - elapsed);
          draftTimer.unref?.();
        }
      }
      if (!sentRoleFrame) {
        sentRoleFrame = true;
        enqueueChunk({ role: "assistant", content: delta }, null);
      } else {
        enqueueChunk({ content: delta }, null);
      }
      if (!settledFirst) {
        settledFirst = true;
        resolveFirst({ mode: "streaming" });
      }
    };

    void complete(onDelta)
      .then((answer) => {
        cleanupGateDraft();
        if (!settledFirst) {
          settledFirst = true;
          resolveFirst({ mode: "completed", answer });
          return;
        }
        chunkModel = answer.model;
        const { usage, toolCalls, finishReason } = commitAnswer(answer);
        if (toolCalls.length > 0) {
          enqueueChunk(
            {
              tool_calls: toolCalls.map((tc, index) => ({
                index,
                id: tc.id,
                type: "function",
                function: {
                  name: tc.function.name,
                  arguments: tc.function.arguments,
                },
              })),
            },
            null,
          );
        }
        enqueueChunk({}, finishReason, usage);
        streamController?.enqueue(encoder.encode("data: [DONE]\n\n"));
        streamController?.close();
      })
      .catch((err: unknown) => {
        cleanupGateDraft();
        this.opts.clearLiveDraft?.(session.jobId);
        if (!settledFirst) {
          settledFirst = true;
          rejectFirst(err);
          return;
        }
        session.interruption = modelInterruption(err);
        const { message } = session.interruption;
        streamController?.enqueue(
          encoder.encode(`data: ${JSON.stringify({ error: { message, type: "server_error" } })}\n\ndata: [DONE]\n\n`),
        );
        streamController?.close();
      });

    const first = await firstActivity;
    if (first.mode === "completed") {
      const { usage, toolCalls, finishReason } = commitAnswer(first.answer);
      return buildOpenAiSseResponse({
        id: completionId,
        created: nowEpochSec,
        model: first.answer.model,
        text: first.answer.text,
        toolCalls,
        finishReason,
        usage,
      });
    }

    return new Response(sseStream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-store",
        connection: "keep-alive",
      },
    });
  }

  async delegate(opts: RunPiInSandboxOptions, batch: SubagentRequest, signal: AbortSignal) {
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
    return runSubagents(path, batch, signal, (brief, active) => this.answerBrief(opts, brief, active, budget, "tool"));
  }

  async answerBrief(
    opts: Pick<RunPiInSandboxOptions, "session" | "sandbox" | "timeoutMs" | "allowNet">,
    brief: string,
    active: AbortSignal,
    budget: number,
    purpose: "tool",
  ) {
    const { session } = opts;
    const store = this.opts.store;
    const { lease } = session;
    const check = () => {
      active.throwIfAborted();
      store.inbox.assertCurrent(lease);
      if (session.parkedApproval || session.stepsUsed + 1 >= session.stepCap) throw new AgentInterruption("turn_steps");
    };
    check();
    let text: string | undefined;
    const token = this.issueToken(session, async (req) => {
      this.revokeToken(token);
      const body = await readJsonBody(req);
      const messages = parseIncomingMessages(body.messages);
      const available = Math.min(budget, session.tokenCap - session.tokensUsed) - Buffer.byteLength(JSON.stringify(messages));
      if (available < 1) throw new AgentInterruption("turn_tokens");
      if (!messages.length || asArray(body.tools)?.length || !body.stream) return openAiError(400, "Invalid subagent request.");
      check();
      this.checkBudget(session.asker);
      session.stepsUsed++;
      store.updateJob(session.jobId, { stepsUsed: session.stepsUsed, updatedAt: this.now() });
      const answer = await this.opts.callModel(session.jobId, {
        messages,
        slot: session.slot,
        think: false,
        purpose,
        maxTokens: Math.min(2048, session.defaultStepTokens, available),
        user: createHash("sha256")
          .update(session.city + session.asker)
          .digest("hex")
          .slice(0, 16),
        onTextDelta: () => undefined,
      });
      const { used, usage } = this.recordUsage(session.asker, messages, answer);
      session.tokensUsed += used;
      store.inbox.assertCurrent(lease);
      store.updateJob(session.jobId, { tokensUsed: session.tokensUsed, updatedAt: this.now() });
      if (answer.cut || answer.calls?.length || !answer.text.trim() || Buffer.byteLength(answer.text) > 32768 || used > budget)
        throw new AgentInterruption("output");
      text = answer.text.trim();
      return buildOpenAiSseResponse({
        id: `chatcmpl_${randomUUID()}`,
        created: Math.floor(this.now() / 1000),
        model: answer.model,
        text,
        toolCalls: [],
        finishReason: "stop",
        usage: openAiUsage(usage),
      });
    });
    try {
      const result = await opts.sandbox.exec({
        language: "sh",
        sessionId: session.jobId,
        cwd: "/workspace",
        signal: active,
        timeoutMs: opts.timeoutMs,
        maxOutputBytes: 32768,
        ...(opts.allowNet === false ? { allowNet: false } : {}),
        code: 'PI_CODING_AGENT_DIR="$PWD/.pol/agent-dir" exec pi --provider pol-gate --model "$POL_MODEL" --no-tools --no-mcp --no-extensions --no-skills --no-context-files --no-prompt-templates --no-session --thinking off --system-prompt "Analyze the supplied brief independently. You cannot use tools, publish, approve, or deliver anything." -p "Brief: $POL_BRIEF"',
        env: { POL_MODEL: this.modelForSlot(session.slot).model, POL_GATE_TOKEN: token, POL_BRIEF: brief },
      });
      if (result.timedOut || result.exitCode !== 0 || !text) throw new AgentInterruption("runtime");
      active.throwIfAborted();
      return text;
    } finally {
      this.revokeToken(token);
    }
  }

  private async handleProgress(req: Request, session: GateRunSession): Promise<Response> {
    const body = await readJsonBody(req);
    this.opts.store.inbox.assertCurrent();
    const kind = body.kind === "tool_call" || body.kind === "tool_result" ? body.kind : undefined;
    const tool = typeof body.tool === "string" ? body.tool.trim() : "";
    if (!kind || !tool || tool.startsWith("pol_")) {
      return jsonResponse(400, { ok: false, error: "progress requires kind (tool_call|tool_result) and non-pol tool name" });
    }
    const callId = typeof body.callId === "string" && body.callId.trim() !== "" ? body.callId.trim() : `pi_${randomUUID().slice(0, 8)}`;
    const state = this.progressState(session);
    if (kind === "tool_call") {
      if (!state.calls.has(callId)) {
        state.calls.add(callId);
        this.opts.store.appendEvent(session.jobId, "tool_call", { callId, tool, input: body.input ?? {} }, this.now());
      }
      return jsonResponse(200, { ok: true, callId });
    }
    if (!state.results.has(callId)) {
      state.results.add(callId);
      const isError = body.isError === true;
      const summary = body.result;
      this.opts.store.appendEvent(
        session.jobId,
        "tool_result",
        { callId, tool, result: isError ? { error: summary } : { output: summary } },
        this.now(),
      );
    }
    return jsonResponse(200, { ok: true, callId });
  }

  private async handleRpc(req: Request, session: GateRunSession): Promise<Response> {
    const body = await readJsonBody(req);
    this.opts.store.inbox.assertCurrent();
    if (session.parkedApproval) return jsonResponse(409, { ok: false, error: "A decision is pending." });
    const rawTool = typeof body.tool === "string" ? body.tool.trim() : "";
    const { allowedTools } = session;
    const available = this.availableTools(session, allowedTools);
    const canonical = available.has(rawTool) || !rawTool.startsWith("pol_") ? rawTool : rawTool.slice(4);
    const toolDef = available.get(canonical);
    if (!toolDef) {
      return jsonResponse(403, { ok: false, error: `tool "${rawTool}" is not exposed via pol-agent-gate` });
    }
    const args = asObject(body.args) ?? {};
    if (toolDef instanceof PluginAgentTool && (toolDef.needsApproval || !asObject(body.args))) {
      try {
        toolDef.parseArguments(body.args ?? {});
      } catch (err) {
        return jsonResponse(400, { ok: false, error: err instanceof Error ? err.message : "Invalid command arguments." });
      }
    }
    const callId =
      toolDef instanceof PluginAgentTool && toolDef.needsApproval
        ? toolDef.approvalId()
        : CITY_PUBLISH_TOOLS.has(canonical)
          ? randomUUID()
          : typeof body.callId === "string" && body.callId.trim() !== ""
            ? body.callId.trim()
            : `call_${randomUUID().replace(/-/g, "").slice(0, 10)}`;

    const isFn = session.is ?? this.opts.is;
    const toolCtx: ToolRunContext = {
      billing: this.billing(session.jobId, "tool"),
      ...(session.lease ? { lease: session.lease } : {}),
      publication: { kind: session.routine ? "routine" : "foreground", callId },
      city: session.city,
      ...(session.citySite !== undefined ? { citySite: session.citySite } : {}),
      asker: session.asker,
      owner: session.owner,
      ...(session.holder !== undefined ? { holder: session.holder } : {}),
      ...(session.cap !== undefined ? { cap: session.cap } : {}),
      ...(session.bot !== undefined ? { bot: session.bot } : {}),
      store: this.opts.store,
      jobId: session.jobId,
      ...(session.runKey !== undefined ? { runKey: session.runKey } : {}),
      signal: session.signal,
      ...(session.plugins !== undefined ? { allowedPlugins: session.plugins } : {}),
      ...(allowedTools && { allowedTools }),
      ...(this.opts.hub ? { hub: this.opts.hub } : {}),
      ...(this.opts.readWebPage ? { readWebPage: this.opts.readWebPage } : {}),
      ...(this.opts.searchWeb ? { searchWeb: this.opts.searchWeb } : {}),
      ...(isFn ? { is: isFn } : {}),
      getTaint: () => this.opts.taint.current(session.jobId),
      ...(session.onPlanUpdated ? { onPlanUpdated: session.onPlanUpdated } : {}),
      ...(session.onDeliverableAdded ? { onDeliverableAdded: session.onDeliverableAdded } : {}),
      ...(session.onMemoryChanged ? { onMemoryChanged: session.onMemoryChanged } : {}),
      ...(session.onHandoff ? { onHandoff: session.onHandoff } : {}),
      ...(session.onSubagents ? { onSubagents: session.onSubagents } : {}),
      ...(this.opts.keepBlob ? { keepBlob: this.opts.keepBlob } : {}),
      ...(this.opts.drawIllustration ? { drawIllustration: this.opts.drawIllustration } : {}),
      attachments: this.opts.attachments ?? this.opts.tools.attachments,
      ...(this.opts.transcribeAudio ? { transcribeAudio: this.opts.transcribeAudio } : {}),
      callModel: async (subReq) => {
        this.checkBudget(session.asker);
        const ans = await this.opts.callModel(session.jobId, {
          messages: subReq.messages,
          slot: subReq.slot,
          purpose: subReq.slot === "writing" ? "writing" : "tool",
          maxTokens: subReq.maxTokens,
          think: subReq.think,
          user: createHash("sha256").update(`${session.city}${session.asker}`).digest("hex").slice(0, 16),
          onTextDelta: () => undefined,
        });
        const { used } = this.recordUsage(session.asker, subReq.messages, ans);
        session.tokensUsed += used;
        this.opts.store.updateJob(session.jobId, { tokensUsed: session.tokensUsed, updatedAt: this.now() });
        return {
          text: ans.text,
          model: ans.model,
          tokens: used,
        };
      },
      now: this.now,
    };

    const flow = checkToolDestinationFlow(toolDef, args, toolCtx, this.opts.taint.current(session.jobId));
    if (!flow.ok) {
      const blocked = {
        blocked: true,
        code: flow.code,
        error: flow.reason,
        taintSources: [...flow.sources],
      };
      this.opts.store.appendEvent(session.jobId, "tool_result", { callId, tool: canonical, result: blocked }, this.now());
      return jsonResponse(200, { ok: false, ...blocked });
    }

    if (canonical === "ask_owner") {
      const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
      const rawOptions = asArray(args.options) ?? [];
      const options = rawOptions.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((s) => s.trim());
      if (!prompt) {
        return jsonResponse(400, { ok: false, error: "ask_owner requires a non-empty prompt" });
      }
      const normalizedArgs = { prompt, options };
      const pending: PendingApproval = {
        callId,
        tool: "ask_owner",
        input: JSON.stringify(normalizedArgs),
      };
      const question: OwnerQuestion = { callId, prompt, options };
      session.parkedApproval = { pending, question };
      const now = this.now();
      this.opts.store.appendEvent(session.jobId, "question", question, now);
      this.opts.store.appendEvent(session.jobId, "approval_req", { callId, tool: "ask_owner", input: pending.input, question }, now);
      return jsonResponse(200, {
        ok: true,
        parked: true,
        status: "waiting_approval",
        callId,
        message: "Question delivered to the task owner; end your turn now and wait for the owner response.",
      });
    }

    const needsApproval =
      typeof toolDef.needsApproval === "function" ? toolDef.needsApproval(args, toolCtx) : toolDef.needsApproval === true;
    if (needsApproval) {
      let input: string;
      try {
        input = JSON.stringify(canonical === "skill_save" ? skillProposal(args, this.sharedSkills(session)) : args);
      } catch (error) {
        return jsonResponse(400, { ok: false, error: error instanceof Error ? error.message : "Invalid approval request." });
      }
      const pending: PendingApproval = {
        callId,
        tool: canonical,
        input,
      };
      const draftPreview =
        canonical === "propose_draft" ? buildProposedDraft(args, toolCtx, this.opts.taint.current(session.jobId)) : undefined;
      session.parkedApproval = { pending };
      this.opts.store.appendEvent(
        session.jobId,
        "approval_req",
        {
          callId,
          tool: canonical,
          input: pending.input,
          ...(draftPreview ? { draft: draftPreview } : {}),
        },
        this.now(),
      );
      return jsonResponse(200, {
        ok: true,
        parked: true,
        status: "waiting_approval",
        callId,
        ...(draftPreview ? { draft: draftPreview } : {}),
      });
    }

    const wasTainted = this.opts.taint.current(session.jobId).kind === "readers";
    this.opts.store.appendEvent(session.jobId, "tool_call", { callId, tool: canonical, input: args }, this.now());
    try {
      const output = await toolDef.execute(args, toolCtx);
      if (!wasTainted && this.opts.taint.current(session.jobId).kind === "readers") {
        await session.onTaintTransition?.();
      }
      const result = canonical === "search_records" ? searchIndex(output) : output;
      if (result instanceof PublicationApproval) {
        const pending = { callId: result.callId, tool: canonical, input: JSON.stringify(args) };
        session.parkedApproval = { pending };
        this.opts.store.appendEvent(session.jobId, "approval_req", pending, this.now());
        return jsonResponse(200, { ok: true, parked: true, status: "waiting_approval", callId: result.callId });
      }
      if (asObject(result)?.error) session.toolInterruption = new AgentInterruption("tool");
      else delete session.toolInterruption;
      this.opts.store.appendEvent(session.jobId, "tool_result", { callId, tool: canonical, result }, this.now());
      return jsonResponse(200, { ok: true, result });
    } catch (err) {
      if (err instanceof TaintFlowError) {
        const blocked = {
          blocked: true,
          code: err.code,
          error: err.message,
          taintSources: [...err.sources],
        };
        this.opts.store.appendEvent(session.jobId, "tool_result", { callId, tool: canonical, result: blocked }, this.now());
        return jsonResponse(200, { ok: false, ...blocked });
      }
      const interruption = toolInterruption(canonical, err);
      session.toolInterruption = interruption ?? new AgentInterruption("tool");
      const message = interruption?.message ?? (err instanceof Error ? err.message : session.toolInterruption.message);
      const errPayload = { error: message, ...(interruption ? { interruption: interruption.kind } : {}) };
      this.opts.store.appendEvent(session.jobId, "tool_result", { callId, tool: canonical, result: errPayload }, this.now());
      return jsonResponse(200, { ok: false, error: message });
    }
  }
}

interface PiBridgeOptions {
  readonly sharedSkills?: readonly BotSkill[];
  readonly allowedTools?: ReadonlySet<string>;
  readonly web?: boolean;
}

export function buildPolPiBridgeSource(opts?: PiBridgeOptions & { readonly tools?: ToolRegistry }): string {
  const tools = opts?.tools ?? new ToolRegistry(createBuiltinTools({ getSandbox: () => undefined, sandboxTimeoutMs: 1000 }));
  return renderPiBridge(tools.capture(), opts);
}

function renderPiBridge(tools: ReadonlyMap<string, AgentTool>, opts: PiBridgeOptions = {}): string {
  const { allowedTools, web, sharedSkills } = opts;
  const registrations: string[] = [];
  const order = (tool: AgentTool) => tool.order ?? (tool.requiresBot ? 3 : 0);
  for (const tool of [...tools.values()].sort((a, b) => order(a) - order(b))) {
    const { name } = tool;
    if (allowedTools && !allowedTools.has(name)) continue;
    const conditions: string[] = [];
    if (tool.requiresBot) conditions.push("process.env.POL_BOT");
    if (CITY_PUBLISH_TOOLS.has(name)) conditions.push("process.env.POL_CAP_CID");
    if ((name === "web_search" || name === "web_fetch") && !web) conditions.push("process.env.POL_WEB === '1'");
    const guard = conditions.length ? `if (${conditions.join(" && ")}) ` : "";
    const label = name.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
    const parameters = name === "skill_save" && sharedSkills?.length ? skillSaveParameters(sharedSkills) : tool.parameters;
    registrations.push(
      `  ${guard}pi.registerTool(makeTool('pol_${name}', ${JSON.stringify(label)}, ${JSON.stringify(tool.description)}, ${JSON.stringify(parameters)}));`,
    );
  }
  return [
    "const GATE_URL = (process.env.POL_GATE_URL || '').replace(/\\/+$/, '');",
    "const GATE_TOKEN = process.env.POL_GATE_TOKEN || '';",
    "async function callGate(tool, args, callId) {",
    "  if (!GATE_URL || !GATE_TOKEN) throw new Error('POL_GATE_URL or POL_GATE_TOKEN is missing');",
    "  const res = await fetch(GATE_URL + '/rpc', {",
    "    method: 'POST',",
    "    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + GATE_TOKEN },",
    "    body: JSON.stringify({ tool, args: args ?? {}, callId }),",
    "  });",
    "  const data = await res.json();",
    "  if (!res.ok || data.ok === false) {",
    "    throw new Error(data.error || ('gate rpc ' + tool + ' failed with status ' + res.status));",
    "  }",
    "  return data.parked ? data : data.result;",
    "}",
    "function makeTool(name, label, description, parameters) {",
    "  return {",
    "    name,",
    "    label,",
    "    exposure: 'model-only',",
    "    description,",
    "    parameters,",
    "    async execute(arg0, arg1) {",
    "      const callId = typeof arg0 === 'string' ? arg0 : undefined;",
    "      const params = typeof arg0 === 'string' ? (arg1 ?? {}) : (arg0 ?? {});",
    "      const out = await callGate(name, params, callId);",
    "      const text = typeof out === 'string' ? out : JSON.stringify(out);",
    "      return { content: [{ type: 'text', text }], ...(out?.parked ? { details: out, terminate: true } : {}) };",
    "    },",
    "  };",
    "}",
    "export default function polBridge(pi) {",
    "  if (typeof pi?.registerTool !== 'function') return;",
    PI_TOOL_PREVIEW,
    PI_LIVE_PROGRESS,
    PI_LIVE_INPUT,
    PI_IMAGE_CONTEXT,
    ...registrations,
    "}",
  ].join("\n");
}

function isToolOfferedToSession(tool: unknown, available: ReadonlyMap<string, AgentTool>): boolean {
  const name = asObject(asObject(tool)?.function)?.name;
  return typeof name !== "string" || !name.startsWith("pol_") || available.has(name) || available.has(name.slice(4));
}

function buildPiModelsJson(gateUrl: string, target: ModelTarget, session: GateRunSession): string {
  const metadata = modelMetadata(target);
  return JSON.stringify(
    {
      providers: {
        "pol-gate": {
          baseUrl: `${gateUrl.replace(/\/+$/, "")}/v1`,
          api: "openai-completions",
          apiKey: "$POL_GATE_TOKEN",
          models: [
            {
              id: target.model,
              name: target.model,
              input: ["text"],
              ...metadata,
              maxTokens: stepOutputLimit(session, metadata.maxTokens),
              compat: {
                supportsStore: false,
                maxTokensField: "max_tokens",
              },
            },
          ],
        },
      },
    },
    null,
    2,
  );
}

function resolveThinkingLevel(
  session: Pick<GateRunSession, "think" | "routine" | "hasAttachments" | "slot">,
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

function buildPiSettingsJson(thinkingLevel: "off" | "low" | "high", target: ModelTarget, search: boolean): string {
  return JSON.stringify(
    {
      defaultProvider: "pol-gate",
      ...(search ? { defaultTools: ["+codemode", "+tool_search"] } : {}),
      defaultModel: target.model,
      defaultThinkingLevel: thinkingLevel,
      retry: { enabled: false, provider: { maxRetries: 0 } },
      defaultProjectTrust: "always",
      quietStartup: true,
      enableInstallTelemetry: false,
    },
    null,
    2,
  );
}

export interface RunPiInSandboxOptions {
  readonly gate: AgentGate;
  readonly gateUrl: string;
  readonly sandbox: SandboxBackend;
  readonly store: AgentStore;
  readonly session: GateRunSession;
  readonly systemPrompt: string;
  readonly prompt: string;
  readonly timeoutMs: number;
  readonly allowNet?: boolean;
  readonly now?: () => number;
}

export interface RunPiInSandboxResult {
  readonly text: string;
  readonly stepsUsed: number;
  readonly tokensUsed: number;
  readonly model?: string;
  readonly parkedApproval?: {
    readonly pending: PendingApproval;
    readonly question?: OwnerQuestion;
  };
  readonly missingPiBinary?: boolean;
  readonly interruption?: AgentInterruption;
  readonly error?: string;
}

function parsePiStdoutEvents(
  stdout: string,
  store: AgentStore,
  jobId: string,
  now: () => number,
  reported?: { readonly calls: ReadonlySet<string>; readonly results: ReadonlySet<string> },
): {
  readonly text: string;
  readonly interruption?: AgentInterruption;
} {
  let last: Record<string, unknown> | undefined;
  let toolFailed = false;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    const ev = asObject(parsed);
    if (!ev || typeof ev.type !== "string") continue;

    if (ev.type === "tool_execution_start" && typeof ev.toolName === "string" && !ev.toolName.startsWith("pol_")) {
      const callId = typeof ev.toolCallId === "string" ? ev.toolCallId : `pi_${randomUUID().slice(0, 8)}`;
      if (!reported?.calls.has(callId)) {
        store.appendEvent(jobId, "tool_call", { callId, tool: ev.toolName, input: ev.args ?? {} }, now());
      }
      continue;
    }

    if (ev.type === "tool_execution_end" && typeof ev.toolName === "string" && !ev.toolName.startsWith("pol_")) {
      const callId = typeof ev.toolCallId === "string" ? ev.toolCallId : `pi_${randomUUID().slice(0, 8)}`;
      toolFailed = ev.isError === true;
      if (!reported?.results.has(callId)) {
        const resObj = asObject(ev.result);
        const summary = resObj ? flattenContent(resObj.content) || resObj : ev.result;
        store.appendEvent(
          jobId,
          "tool_result",
          { callId, tool: ev.toolName, result: ev.isError === true ? { error: summary } : { output: summary } },
          now(),
        );
      }
      continue;
    }

    if (ev.type === "message_end") {
      const message = asObject(ev.message);
      if (message?.role === "assistant") last = message;
    }
  }

  if (/\n\[truncated \d+ chars\]\s*$/.test(stdout)) return { text: "", interruption: new AgentInterruption("truncated") };
  if (last?.stopReason === "aborted") return { text: "", interruption: new AgentInterruption("aborted") };
  if (last?.stopReason === "length") return { text: "", interruption: new AgentInterruption("output") };
  const text = flattenContent(last?.content).trim();
  if (!text || (last?.stopReason && last.stopReason !== "stop"))
    return { text: "", interruption: new AgentInterruption(toolFailed ? "tool" : "incomplete") };
  return { text };
}

export async function runPiInSandbox(opts: RunPiInSandboxOptions): Promise<RunPiInSandboxResult> {
  const now = opts.now ?? Date.now;
  const target = opts.gate.modelForSlot(opts.session.slot);
  const citySite =
    opts.allowNet !== false && (opts.session.allowedTools?.has("search_records") ?? true) && opts.session.plugins?.length !== 0
      ? opts.session.citySite?.trim()
      : undefined;
  const apps = AI_QUERYABLE_PLUGINS.filter((app) => !opts.session.plugins || opts.session.plugins.includes(app));
  const pol =
    citySite && apps.length
      ? {
          command: "pol",
          args: [
            "mcp",
            "--compact",
            "--city",
            citySite,
            "--apps",
            apps.join(","),
            "--pass",
            JSON.stringify({ allow: apps, effects: ["read"] }),
          ],
          exposure: "deferred",
          description: "Read public city data via pol.apps, pol.describe, and pol.call.",
        }
      : undefined;
  const thinkingLevel = resolveThinkingLevel(opts.session, opts.prompt, target, Boolean(opts.store.recap(opts.session.jobId)));
  opts.session.thinkingLevel = thinkingLevel;
  const bridgeFiles: readonly SandboxStagedFile[] = [
    { path: ".pol/pi-output.mjs", bytes: new Uint8Array(Buffer.from(PI_OUTPUT_FILTER, "utf8")) },
    {
      path: ".pol/pol-bridge.mjs",
      bytes: new Uint8Array(Buffer.from(opts.gate.bridgeSource(opts.session), "utf8")),
    },
    {
      path: ".pol/SYSTEM.md",
      bytes: new Uint8Array(Buffer.from(opts.systemPrompt, "utf8")),
    },
    {
      path: ".pol/agent-dir/models.json",
      bytes: new Uint8Array(Buffer.from(buildPiModelsJson(opts.gateUrl, target, opts.session), "utf8")),
    },
    {
      path: ".pol/agent-dir/settings.json",
      bytes: new Uint8Array(Buffer.from(buildPiSettingsJson(thinkingLevel, target, Boolean(pol)), "utf8")),
    },
    {
      path: ".pol/agent-dir/mcp.json",
      bytes: Buffer.from(JSON.stringify({ mcpServers: { pol } })),
    },
    ...(opts.session.pluginSchemas && opts.session.pluginSchemas.trim() !== ""
      ? [
          {
            path: ".pol/plugins.json",
            bytes: new Uint8Array(Buffer.from(opts.session.pluginSchemas.trim(), "utf8")),
          },
        ]
      : []),
    ...(opts.session.soul !== undefined || opts.session.bot !== undefined
      ? [
          {
            path: ".pol/SOUL.md",
            bytes: new Uint8Array(Buffer.from(opts.session.soul ?? "", "utf8")),
          },
        ]
      : []),
    ...(opts.session.passCredentialJson
      ? [
          {
            path: ".pol/pass.json",
            bytes: new Uint8Array(Buffer.from(opts.session.passCredentialJson, "utf8")),
          },
        ]
      : []),
  ];

  const hasBotSkills = await opts.gate.stagePiWorkspace(opts.sandbox, opts.session, bridgeFiles, opts.timeoutMs, opts.allowNet);

  const webAllowed =
    !opts.session.allowedTools || opts.session.allowedTools.has("web_search") || opts.session.allowedTools.has("web_fetch");
  opts.store.inbox.assertCurrent(opts.session.lease);
  const children = new AbortController();
  const signal = AbortSignal.any([opts.session.signal, children.signal, AbortSignal.timeout(Math.ceil(opts.timeoutMs))]);
  let busy = false;
  opts.session.onSubagents = async (batch) => {
    if (busy) throw new Error("A subagent batch is already running.");
    busy = true;
    try {
      return await opts.gate.delegate(opts, batch, signal);
    } finally {
      busy = false;
    }
  };
  const jobToken = opts.gate.issueToken(opts.session);
  try {
    const sessionArgs = `--session ./.pi/session.jsonl -e ./.pol/pol-bridge.mjs --skill /opt/pol-agent/skills${hasBotSkills ? ` --skill ./${BOT_SKILL_DIR}` : ""}`;
    const execRes = await opts.sandbox.exec({
      language: "sh",
      code: [
        "if ! command -v pi >/dev/null 2>&1; then exit 127; fi",
        ...(opts.session.bot ? [] : [`${CLEAR_BOT_SKILLS} || exit 1`]),
        "mkdir -p ./.pi",
        `exec bash -o pipefail -c 'PI_CODING_AGENT_DIR="$PWD/.pol/agent-dir" exec pi --mode json --provider pol-gate --model "$POL_MODEL" --append-system-prompt ./.pol/SYSTEM.md ${sessionArgs} -p "$POL_PROMPT" | node ./.pol/pi-output.mjs'`,
      ].join("\n"),
      timeoutMs: opts.timeoutMs,
      maxOutputBytes: 512_000,
      signal: opts.session.signal,
      sessionId: opts.session.jobId,
      cwd: "/workspace",
      ...(opts.allowNet === false ? { allowNet: false } : {}),
      env: {
        POL_GATE_URL: opts.gateUrl.replace(/\/+$/, ""),
        POL_GATE_TOKEN: jobToken,
        POL_PROMPT: opts.prompt,
        ...(citySite ? { POL_CITY: citySite } : { POL_LOCAL: "1" }),
        POL_MODEL: target.model,
        ...(opts.session.bot ? { POL_BOT: opts.session.bot } : {}),
        ...(webAllowed ? { POL_WEB: "1" } : {}),
        ...(opts.session.holder && opts.session.cap
          ? {
              POL_PASS_FILE: "/workspace/.pol/pass.json",
              POL_AGENT_DID: opts.session.holder,
              POL_CAP_CID: opts.session.cap,
              POL_CITY_DID: opts.session.city,
              ...(opts.session.citySite ? { POL_CITY_URL: opts.session.citySite } : {}),
            }
          : {}),
      },
    });

    if (execRes.exitCode === 127) {
      return {
        text: "",
        stepsUsed: opts.session.stepsUsed,
        tokensUsed: opts.session.tokensUsed,
        missingPiBinary: true,
      };
    }

    opts.store.inbox.assertCurrent(opts.session.lease);
    const parsed = parsePiStdoutEvents(execRes.stdout, opts.store, opts.session.jobId, now, opts.gate.liveProgressFor(opts.session));
    if (opts.session.parkedApproval) {
      return {
        text: parsed.text,
        stepsUsed: opts.session.stepsUsed,
        tokensUsed: opts.session.tokensUsed,
        ...(opts.session.model ? { model: opts.session.model } : {}),
        parkedApproval: opts.session.parkedApproval,
      };
    }

    let failure = opts.session.interruption;
    if (execRes.timedOut) failure ??= new AgentInterruption("turn_time");
    if (parsed.interruption?.kind === "incomplete") failure ??= opts.session.toolInterruption;
    failure ??= parsed.interruption;
    if (execRes.exitCode !== 0) failure ??= new AgentInterruption("runtime");
    return {
      text: failure ? "" : parsed.text,
      stepsUsed: opts.session.stepsUsed,
      tokensUsed: opts.session.tokensUsed,
      ...(opts.session.model ? { model: opts.session.model } : {}),
      ...(failure ? { interruption: failure, error: failure.message } : {}),
    };
  } finally {
    opts.gate.revokeToken(jobToken);
    delete opts.session.onSubagents;
    children.abort();
  }
}
