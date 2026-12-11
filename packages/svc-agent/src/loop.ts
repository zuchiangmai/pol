import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { type Live, readLive } from "@pol/boot/config";
import type { AgentJobState, AgentRoleId } from "@pol/contract/svc/agent";
import type { Storage } from "@pol/host";
import {
  AI_CAPABILITY_PROFILE_IDS,
  AI_CAPABILITY_PROFILES,
  AI_QUERYABLE_PLUGINS,
  type AiAccessStanding,
  type AiCapabilityProfileId,
  type AiQueryablePlugin,
  type AiSlot,
  type AiSubCapability,
  asArray,
  asFailure,
  asObject,
  type CityServiceHub,
  defaultCityRoutes,
  isAiCapabilityProfileId,
  type KeyState,
  type Meter,
  narrowAiCapabilityUses,
  parseAiSlot,
  resolveAiCapabilityProfile,
  SvcFailure,
  type Who,
} from "@pol/svc-kit";
import { Cid, DRISL, decode, resolvePath, toHex } from "@pol/zu";
import { type CheckpointRecord, type CheckpointStore, MemoryCheckpointStore } from "./checkpoints.ts";
import { type AgentGate, type GateRunSession, runPiInSandbox } from "./gate.ts";
import { buildRoleSystemPrompt, canAccessJob, parseAgentRole, resolveJobOwner } from "./roles.ts";
import { isBlockedHost, type SandboxBackend, type SandboxStagedFile } from "./sandbox.ts";
import type {
  AgentEventRow,
  AgentJobRow,
  AgentStore,
  CheckpointStateSnapshot,
  DeliverableItem,
  OwnerQuestion,
  PendingApproval,
  PlanStepItem,
  StoredMessage,
  ToolCallItem,
} from "./store.ts";
import {
  classifyRecordScope,
  intersectReaderScopes,
  observeRecord,
  PUBLIC_SCOPE,
  type ReaderScope,
  type SessionTaintTracker,
  TaintFlowError,
} from "./taint.ts";
import {
  type AgentTool,
  buildProposedDraft,
  checkToolDestinationFlow,
  isPrivateRecordType,
  type ToolRegistry,
  type ToolRunContext,
  toOpenAiTool,
} from "./tools.ts";

export interface AgentChatRequest {
  readonly messages: readonly StoredMessage[];
  readonly slot: AiSlot;
  readonly maxTokens: number;
  readonly think: boolean;
  readonly tools?: readonly unknown[];
  readonly timeoutMs?: number;
  readonly user: string;
}

export interface AgentChatAnswer {
  readonly text: string;
  readonly calls?: readonly unknown[];
  readonly model: string;
  readonly tokens: number;
  readonly cut: boolean;
}

export interface AgentCompleter {
  readonly provider: string;
  readonly model: string;
  chat(req: AgentChatRequest, key: string): Promise<AgentChatAnswer>;
}

export interface LoopLimits {
  readonly enabled: Live<boolean>;
  readonly defaultSlot: Live<string>;
  readonly running: Live<number>;
  readonly maxPerPerson: Live<number>;
  readonly maxSteps: Live<number>;
  readonly maxTokensPerJob: Live<number>;
  readonly defaultStepTokens: Live<number>;
  readonly maxMessages: Live<number>;
  readonly maxChars: Live<number>;
  readonly wallTimeMs: Live<number>;
  readonly sandboxEnabled: Live<boolean>;
  readonly sandboxTimeoutMs?: Live<number>;
  readonly useInVmPi?: Live<boolean>;
}

export interface StartAttachmentInput {
  readonly name: string;
  readonly mime: string;
  readonly text?: string;
  readonly base64?: string;
  readonly cid?: string;
}

export interface StartJobInput {
  readonly id?: string;
  readonly bot?: string;
  readonly owner?: string;
  readonly role?: string;
  readonly profile?: string;
  readonly uses?: readonly string[];
  readonly ask: string;
  readonly plugins?: readonly string[];
  readonly pluginSchemas?: string;
  readonly tainted?: boolean;
  readonly attachments?: readonly StartAttachmentInput[];
  readonly fromJob?: string;
  readonly fromCheckpoint?: number;
  readonly slot?: string;
  readonly think?: boolean;
  readonly sandbox?: boolean;
  readonly maxSteps?: number;
}

export interface ApproveJobInput {
  readonly job: string;
  readonly callId: string;
  readonly allow: boolean;
  readonly input?: string;
}

export interface RestoreJobInput {
  readonly job: string;
  readonly seq: number;
  readonly ask?: string;
}

export interface AgentRunnerOptions {
  readonly city: string;
  readonly store: AgentStore;
  readonly storage?: Storage;
  readonly checkpoints?: CheckpointStore;
  readonly closeSandboxOnDone?: boolean;
  readonly tools: ToolRegistry;
  readonly limits: LoopLimits;
  readonly keys: KeyState;
  readonly completer: AgentCompleter;
  readonly hub?: CityServiceHub;
  readonly meter: Meter;
  readonly getSandbox: () => SandboxBackend | undefined;
  readonly gate?: AgentGate;
  readonly getPublicGateUrl?: () => string | undefined;
  readonly isCoordinator?: (asker: string) => boolean;
  readonly is?: (asker: string | undefined, who: Who) => boolean;
  readonly keepBlob?: ToolRunContext["keepBlob"];
  readonly drawIllustration?: ToolRunContext["drawIllustration"];
  readonly taint?: SessionTaintTracker;
  readonly onJobClosed?: (jobId: string) => void;
  readonly now?: () => number;
}

interface PendingWorkspaceBootstrap {
  readonly branchArchive?: Uint8Array;
  readonly stagedFiles: readonly SandboxStagedFile[];
}

interface ActiveRun {
  readonly asker: string;
  readonly owner: string;
  readonly controller: AbortController;
  readonly startedAt: number;
  readonly steers: string[];
  stopped: boolean;
  promise: Promise<void>;
}

const MAX_TOTAL_ATTACHMENT_BYTES = 32 * 1024 * 1024;
const DEFAULT_SANDBOX_OP_TIMEOUT_MS = 60_000;

function parseSlot(raw: string | undefined): AiSlot {
  return parseAiSlot(raw);
}

function parseCapabilityProfile(raw: string | undefined): AiCapabilityProfileId | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const clean = raw.trim().toLowerCase();
  if (isAiCapabilityProfileId(clean)) return clean;
  throw new SvcFailure("bad", `profile must be one of ${AI_CAPABILITY_PROFILE_IDS.join(", ")}`);
}

const SANDBOX_WORKSPACE_TOOLS = new Set(["sandbox_exec", "codemode", "read_file", "write_file", "edit_file", "ls", "find", "grep"]);

const RECORD_TOOLS = new Set(["search_records", "get_record", "propose_draft", "list_services"]);

function isToolAllowedForJob(tool: AgentTool, job: Pick<AgentJobRow, "uses">, includeSandbox: boolean): boolean {
  if (!includeSandbox && (tool.requiresSandbox === true || tool.name === "sandbox_exec")) {
    return false;
  }
  if (job.uses === undefined) {
    return true;
  }
  const caps = new Set<AiSubCapability>(job.uses);
  if (tool.name === "draw_illustration" && !caps.has("art")) return false;
  if (SANDBOX_WORKSPACE_TOOLS.has(tool.name) && !caps.has("sandbox")) return false;
  if (RECORD_TOOLS.has(tool.name) && !caps.has("records")) return false;
  return true;
}

function estimateTokens(messages: readonly StoredMessage[], text: string): number {
  let chars = text.length;
  for (const m of messages) chars += m.content.length;
  return Math.max(1, Math.ceil(chars / 4));
}

function parseToolCalls(rawCalls: readonly unknown[] | undefined): ToolCallItem[] {
  if (!rawCalls || rawCalls.length === 0) return [];
  const out: ToolCallItem[] = [];
  for (let i = 0; i < rawCalls.length; i++) {
    const item = asObject(rawCalls[i]);
    const fn = asObject(item?.function);
    const name = typeof fn?.name === "string" ? fn.name : "";
    if (!name) continue;
    const id = typeof item?.id === "string" && item.id.trim() !== "" ? item.id : `call_${i + 1}`;
    const rawArgs = fn?.arguments;
    const args = typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs ?? {});
    out.push({ id, name, arguments: args });
  }
  return out;
}

function parseToolArgs(raw: string): Record<string, unknown> {
  if (!raw || raw.trim() === "") return {};
  const parsed: unknown = JSON.parse(raw);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("tool arguments must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

function condenseMessages(messages: readonly StoredMessage[], maxMessages: number, maxChars: number): StoredMessage[] {
  const list = [...messages];
  const totalChars = (items: readonly StoredMessage[]): number => items.reduce((sum, m) => sum + m.content.length, 0);
  if (list.length <= maxMessages && totalChars(list) <= maxChars) return list;
  const head = list.slice(0, Math.min(2, list.length));
  const tail: StoredMessage[] = [];
  let budget = Math.max(2_000, maxChars - totalChars(head) - 512);
  const maxTail = Math.max(2, maxMessages - head.length - 1);
  for (let i = list.length - 1; i >= head.length && tail.length < maxTail; i--) {
    const msg = list[i];
    if (!msg) continue;
    if (tail.length > 0 && msg.content.length > budget) break;
    tail.unshift(msg);
    budget -= msg.content.length;
  }
  const omitted = list.length - head.length - tail.length;
  if (omitted <= 0) return list;
  return [...head, { role: "system", content: `[context condensed: ${omitted} earlier intermediate messages omitted]` }, ...tail];
}

function needsToolApproval(tool: AgentTool, input: Record<string, unknown>, ctx: ToolRunContext): boolean {
  if (typeof tool.needsApproval === "function") return tool.needsApproval(input, ctx);
  return tool.needsApproval === true;
}

function sanitizeAttachmentFilename(rawName: string, index: number, used: Set<string>): string {
  const base = posix.basename(rawName.replace(/\\/g, "/")).trim();
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^_+|_+$/g, "");
  const stem = !cleaned || cleaned === "." || cleaned === ".." ? `attachment_${index + 1}` : cleaned;
  if (!used.has(stem)) {
    used.add(stem);
    return stem;
  }
  const ext = posix.extname(stem);
  const nameOnly = ext ? stem.slice(0, -ext.length) : stem;
  let suffix = 2;
  while (used.has(`${nameOnly}_${suffix}${ext}`)) {
    suffix += 1;
  }
  const unique = `${nameOnly}_${suffix}${ext}`;
  used.add(unique);
  return unique;
}

function encodeFallbackSnapshot(snapshot: Omit<CheckpointStateSnapshot, "workspaceArchive">): Uint8Array {
  return new Uint8Array(
    Buffer.from(
      JSON.stringify({
        format: "pol-agent-session-v1",
        messages: snapshot.messages,
        plan: snapshot.plan,
        deliverables: snapshot.deliverables,
        ...(snapshot.text !== undefined ? { text: snapshot.text } : {}),
      }),
      "utf8",
    ),
  );
}

function parseFallbackSnapshot(bytes: Uint8Array): CheckpointStateSnapshot | undefined {
  try {
    const obj = asObject(JSON.parse(Buffer.from(bytes).toString("utf8")));
    if (obj?.format !== "pol-agent-session-v1") return undefined;
    return {
      messages: Array.isArray(obj.messages) ? (obj.messages as StoredMessage[]) : [],
      plan: Array.isArray(obj.plan) ? (obj.plan as PlanStepItem[]) : [],
      deliverables: Array.isArray(obj.deliverables) ? (obj.deliverables as DeliverableItem[]) : [],
      ...(typeof obj.text === "string" ? { text: obj.text } : {}),
      workspaceArchive: false,
    };
  } catch {
    return undefined;
  }
}

function isReachablePublicHttpsGate(urlRaw: string | undefined): urlRaw is string {
  if (!urlRaw) return false;
  try {
    const parsed = new URL(urlRaw);
    if (parsed.protocol !== "https:") return false;
    return !isBlockedHost(parsed.hostname);
  } catch {
    return false;
  }
}

export class AgentRunner {
  private readonly city: string;
  private readonly store: AgentStore;
  private readonly storage?: Storage;
  private readonly checkpoints: CheckpointStore;
  private readonly closeSandboxOnDone: boolean;
  private readonly tools: ToolRegistry;
  private readonly limits: LoopLimits;
  private readonly keys: KeyState;
  private readonly completer: AgentCompleter;
  private readonly hub?: CityServiceHub;
  private readonly meter: Meter;
  private readonly getSandbox: () => SandboxBackend | undefined;
  private readonly gate?: AgentGate;
  private readonly getPublicGateUrl?: () => string | undefined;
  private readonly isCoordinator: (asker: string) => boolean;
  private readonly isFn?: (asker: string | undefined, who: Who) => boolean;
  private readonly keepBlob?: ToolRunContext["keepBlob"];
  private readonly drawIllustration?: ToolRunContext["drawIllustration"];
  private readonly taint: SessionTaintTracker;
  private readonly onJobClosed?: (jobId: string) => void;
  private readonly now: () => number;
  private readonly active = new Map<string, ActiveRun>();
  private readonly pendingBootstraps = new Map<string, PendingWorkspaceBootstrap>();
  private readonly liveSandboxSessions = new Set<string>();
  private readonly inVmPiJobs = new Set<string>();
  private disposed = false;

  constructor(opts: AgentRunnerOptions) {
    this.city = opts.city;
    this.store = opts.store;
    if (opts.storage) this.storage = opts.storage;
    this.checkpoints = opts.checkpoints ?? new MemoryCheckpointStore();
    this.closeSandboxOnDone = opts.closeSandboxOnDone ?? opts.checkpoints !== undefined;
    this.tools = opts.tools;
    this.limits = opts.limits;
    this.keys = opts.keys;
    this.completer = opts.completer;
    if (opts.hub) this.hub = opts.hub;
    this.meter = opts.meter;
    this.getSandbox = opts.getSandbox;
    if (opts.gate) this.gate = opts.gate;
    if (opts.getPublicGateUrl) this.getPublicGateUrl = opts.getPublicGateUrl;
    this.isCoordinator = opts.isCoordinator ?? (opts.is ? (asker) => opts.is?.(asker, "coordinator") === true : () => false);
    if (opts.is) this.isFn = opts.is;
    if (opts.keepBlob) this.keepBlob = opts.keepBlob;
    if (opts.drawIllustration) this.drawIllustration = opts.drawIllustration;
    this.taint = opts.taint ?? opts.tools.taint;
    this.taint.bindPersistence({
      load: (jobId) => this.store.getJobTaint(jobId),
      save: (jobId, scope) => {
        this.store.setJobTaint(jobId, scope);
      },
    });
    if (opts.onJobClosed) this.onJobClosed = opts.onJobClosed;
    this.now = opts.now ?? Date.now;
  }

  getSessionTaint(jobId: string): ReaderScope {
    return this.taint.current(jobId);
  }

  hasModelBackend(): boolean {
    const routed = this.hub !== undefined && this.hub.aiChain("main").length > 0;
    return routed || this.keys.key !== undefined;
  }

  private readSandboxTimeoutMs(): number {
    return this.limits.sandboxTimeoutMs ? readLive(this.limits.sandboxTimeoutMs) : DEFAULT_SANDBOX_OP_TIMEOUT_MS;
  }

  private resolveCidAttachment(asker: string, owner: string, rawCid: string): { readonly bytes: Uint8Array; readonly taint: ReaderScope } {
    if (!this.storage) {
      throw new SvcFailure("bad", "host blob storage is not available for CID attachments");
    }
    let cid: Cid;
    try {
      cid = Cid.parse(rawCid.trim());
    } catch {
      throw new SvcFailure("bad", `invalid attachment cid: ${rawCid}`);
    }
    let bytes: Uint8Array | undefined;
    if (cid.codec === DRISL) {
      bytes = this.storage.block(cid);
    } else {
      try {
        const hostBlobFile = join(this.storage.root, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString());
        bytes = new Uint8Array(readFileSync(hostBlobFile));
      } catch {
        bytes = undefined;
      }
    }
    if (!bytes) {
      throw new SvcFailure("none", `attachment blob ${rawCid} is not held by this host`);
    }

    let sawPublic = false;
    let sawForeignRestricted = false;
    const readableScopes: ReaderScope[] = [];

    for (const holder of this.storage.blobHolders(cid)) {
      for (const ref of holder.referring(cid)) {
        const top = resolvePath(holder.atPath(ref.type, ref.key), this.storage.lookup).current[0];
        if (!top?.cid.equals(ref.cid) || top.header.body === null) continue;
        if (isPrivateRecordType(top.header.type)) {
          if (holder.did === asker || holder.did === owner) {
            readableScopes.push(observeRecord(PUBLIC_SCOPE, { by: holder.did, type: top.header.type }));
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
        } else if (classified.readers.has(asker) || classified.readers.has(owner)) {
          readableScopes.push(
            observeRecord(PUBLIC_SCOPE, {
              by: holder.did,
              type: top.header.type,
              ...(bodyObj ? { body: bodyObj } : {}),
            }),
          );
        } else {
          sawForeignRestricted = true;
        }
      }
    }

    if (!sawPublic && readableScopes.length === 0 && sawForeignRestricted) {
      throw new SvcFailure("deny", "attachment blob belongs to another user's private record");
    }

    let scope: ReaderScope = PUBLIC_SCOPE;
    if (!sawPublic && readableScopes.length > 0) {
      for (const item of readableScopes) {
        scope = intersectReaderScopes(scope, item);
      }
    }
    return { bytes, taint: scope };
  }

  start(
    asker: string,
    input: StartJobInput,
  ): {
    readonly job: string;
    readonly state: AgentJobState;
    readonly bot?: string;
    readonly owner: string;
    readonly role: AgentRoleId;
    readonly profile?: AiCapabilityProfileId;
  } {
    this.assertEnabled();
    const ask = input.ask.trim();
    if (!ask) throw new SvcFailure("bad", "give a non-empty prompt in ask");
    const explicitProfileId = parseCapabilityProfile(input.profile);
    const role = parseAgentRole(
      input.role ??
        (explicitProfileId === "writing"
          ? "editor"
          : explicitProfileId === "curation"
            ? "curator"
            : explicitProfileId === "operations"
              ? "clerk"
              : undefined),
    );
    const profileId: AiCapabilityProfileId | undefined =
      explicitProfileId ??
      (this.hub
        ? role === "editor"
          ? "writing"
          : role === "curator"
            ? "curation"
            : role === "clerk"
              ? "operations"
              : "assistant"
        : undefined);
    const resolvedProfile = profileId
      ? this.hub
        ? this.hub.capabilityProfile(profileId)
        : resolveAiCapabilityProfile(defaultCityRoutes(), profileId, () => this.keys.key !== undefined)
      : undefined;
    const maxChars = resolvedProfile
      ? Math.max(readLive(this.limits.maxChars), resolvedProfile.budget.maxChars)
      : readLive(this.limits.maxChars);
    if (ask.length > maxChars) throw new SvcFailure("big", `ask has more than ${maxChars} characters`);

    const owner = resolveJobOwner(this.city, asker, input.owner, this.isCoordinator);
    const meetsStanding = (who: AiAccessStanding): boolean => {
      if (!this.isFn) return true;
      if (who === "coordinator") return this.isFn(asker, "coordinator");
      if (who === "curator") return this.isFn(asker, "curator") || this.isFn(asker, "coordinator");
      return this.isFn(asker, "resident") || this.isFn(asker, "curator") || this.isFn(asker, "coordinator");
    };
    if (resolvedProfile && !meetsStanding(resolvedProfile.who)) {
      throw new SvcFailure("deny", `the ${resolvedProfile.id} capability requires ${resolvedProfile.who} standing in this city`);
    }
    const cleanClientId = input.id !== undefined && input.id.trim() !== "" ? input.id.trim() : undefined;
    const bot = input.bot !== undefined && input.bot.trim() !== "" ? input.bot.trim() : undefined;
    const requestedPlugins = Array.isArray(input.plugins)
      ? [
          ...new Set(
            input.plugins
              .filter((p): p is string => typeof p === "string")
              .map((p) => p.trim().toLowerCase())
              .filter((p) => p !== ""),
          ),
        ]
      : undefined;
    const isQueryableCityPlugin = (p: string): p is AiQueryablePlugin => (AI_QUERYABLE_PLUGINS as readonly string[]).includes(p);
    const narrowed = resolvedProfile ? narrowAiCapabilityUses(resolvedProfile, input.uses, requestedPlugins) : undefined;
    const effectiveUses: readonly AiSubCapability[] | undefined = narrowed
      ? narrowed.capabilities
      : Array.isArray(input.uses)
        ? AI_CAPABILITY_PROFILES.assistant.defaultUses.maxCapabilities.filter((c) =>
            input.uses?.some((u) => typeof u === "string" && u.trim().toLowerCase() === c),
          )
        : undefined;
    const nonCityDevicePlugins = requestedPlugins ? requestedPlugins.filter((p) => !isQueryableCityPlugin(p)) : [];
    const plugins: readonly string[] | undefined = narrowed ? [...narrowed.plugins, ...nonCityDevicePlugins] : requestedPlugins;
    const pluginSchemas = input.pluginSchemas !== undefined && input.pluginSchemas.trim() !== "" ? input.pluginSchemas.trim() : undefined;

    this.meter.check(owner, 1);

    if (cleanClientId !== undefined) {
      const existing = this.store.findJobByClientId(this.city, asker, cleanClientId);
      if (existing) {
        return {
          job: existing.id,
          state: existing.state,
          ...(existing.bot !== undefined ? { bot: existing.bot } : {}),
          owner: existing.owner,
          role: existing.role,
          ...(existing.profile !== undefined ? { profile: existing.profile } : {}),
        };
      }
    }

    let initialTaint: ReaderScope =
      input.tainted === true ? observeRecord(PUBLIC_SCOPE, { by: asker, type: "me/device-plugin" }) : PUBLIC_SCOPE;
    let branchArchive: Uint8Array | undefined;
    let branchedHistory: readonly StoredMessage[] | undefined;
    let branchedPlan: readonly PlanStepItem[] | undefined;
    let branchedDeliverables: readonly DeliverableItem[] | undefined;

    if (input.fromJob !== undefined && input.fromJob.trim() !== "") {
      const srcJob = this.requireAccessible(asker, input.fromJob.trim());
      const targetSeq =
        input.fromCheckpoint !== undefined ? Math.trunc(input.fromCheckpoint) : srcJob.checkpoints[srcJob.checkpoints.length - 1]?.seq;
      if (targetSeq === undefined) {
        throw new SvcFailure("bad", `source job ${srcJob.id} has no saved checkpoints`);
      }
      let archive: Uint8Array | undefined;
      try {
        archive = this.checkpoints.load(this.city, srcJob.owner, srcJob.id, targetSeq);
      } catch (err) {
        throw new SvcFailure("bad", err instanceof Error ? err.message : "checkpoint integrity check failed");
      }
      if (!archive) {
        throw new SvcFailure("none", `no checkpoint ${targetSeq} on job ${srcJob.id}`);
      }
      const snap = this.store.getCheckpointState(srcJob.id, targetSeq) ?? parseFallbackSnapshot(archive);
      initialTaint = intersectReaderScopes(initialTaint, srcJob.taint);
      if (snap) {
        branchedHistory = snap.messages;
        branchedPlan = snap.plan;
        branchedDeliverables = snap.deliverables;
        if (snap.workspaceArchive) {
          branchArchive = archive;
        }
      }
    }

    const stagedFiles: SandboxStagedFile[] = [];
    const inlineAttachmentBlocks: string[] = [];
    const attachmentPaths: string[] = [];
    const usedNames = new Set<string>();
    let totalAttachmentBytes = 0;

    const inlinePreviewLimit = resolvedProfile ? resolvedProfile.budget.inlineAttachmentBytes : 32_000;
    const blobsAllowed = effectiveUses === undefined || effectiveUses.includes("blobs");

    for (let i = 0; i < (input.attachments?.length ?? 0); i++) {
      const att = input.attachments?.[i];
      if (!att) continue;
      if (!blobsAllowed) {
        throw new SvcFailure("deny", "attachments are disabled by this capability profile");
      }
      const safeName = sanitizeAttachmentFilename(att.name, i, usedNames);
      const relPath = `inputs/${safeName}`;
      let bytes: Uint8Array;
      if (typeof att.text === "string") {
        bytes = new Uint8Array(Buffer.from(att.text, "utf8"));
      } else if (typeof att.base64 === "string" && att.base64.trim() !== "") {
        bytes = new Uint8Array(Buffer.from(att.base64, "base64"));
      } else if (typeof att.cid === "string" && att.cid.trim() !== "") {
        const resolved = this.resolveCidAttachment(asker, owner, att.cid);
        bytes = resolved.bytes;
        initialTaint = intersectReaderScopes(initialTaint, resolved.taint);
      } else {
        throw new SvcFailure("bad", `attachment "${att.name}" must supply text, base64, or cid`);
      }
      totalAttachmentBytes += bytes.byteLength;
      if (totalAttachmentBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
        throw new SvcFailure("big", "attachments exceed 32 MB total limit");
      }
      stagedFiles.push({ path: relPath, bytes });
      attachmentPaths.push(`/workspace/${relPath}`);
      if (typeof att.text === "string" || att.mime.startsWith("text/") || att.mime === "application/json") {
        const preview = Buffer.from(bytes.subarray(0, Math.min(bytes.byteLength, inlinePreviewLimit))).toString("utf8");
        inlineAttachmentBlocks.push(`[Attachment /workspace/${relPath} (${att.mime})]\n${preview}`);
      }
    }

    const hasAttachments = stagedFiles.length > 0;
    const sandboxPermittedByProfile = effectiveUses === undefined || effectiveUses.includes("sandbox");
    const sandboxRequested =
      sandboxPermittedByProfile &&
      input.sandbox !== false &&
      (input.sandbox === true || ((hasAttachments || resolvedProfile !== undefined) && readLive(this.limits.sandboxEnabled)));
    const sandboxWillRun = sandboxRequested && readLive(this.limits.sandboxEnabled) && this.getSandbox() !== undefined;
    if (pluginSchemas !== undefined && sandboxRequested) {
      stagedFiles.push({
        path: ".pol/plugins.json",
        bytes: new Uint8Array(Buffer.from(pluginSchemas, "utf8")),
      });
    }
    const systemPrompt = buildRoleSystemPrompt(role, {
      city: this.city,
      owner,
      ...(bot !== undefined ? { bot } : {}),
      ...(plugins !== undefined ? { plugins } : {}),
      ...(effectiveUses !== undefined ? { uses: effectiveUses } : {}),
      ...(pluginSchemas !== undefined ? { pluginSchemas, pluginSchemasStaged: sandboxWillRun } : {}),
      ...(attachmentPaths.length > 0 ? { attachmentPaths } : {}),
    });

    const userContent = !sandboxWillRun && inlineAttachmentBlocks.length > 0 ? `${ask}\n\n${inlineAttachmentBlocks.join("\n\n")}` : ask;

    const priorWithoutSystem = (branchedHistory ?? []).filter((m, idx) => !(idx === 0 && m.role === "system"));
    const initialMessages: StoredMessage[] = [
      { role: "system", content: systemPrompt },
      ...priorWithoutSystem,
      { role: "user", content: userContent },
    ];

    const slot = parseSlot(input.slot ?? resolvedProfile?.slot ?? readLive(this.limits.defaultSlot));
    const think = input.think !== undefined ? input.think === true : (resolvedProfile?.think ?? false);
    const maxStepsLimit = readLive(this.limits.maxSteps);
    const defaultProfileSteps = resolvedProfile ? Math.min(maxStepsLimit, resolvedProfile.budget.maxSteps) : undefined;
    const maxSteps = input.maxSteps === undefined ? defaultProfileSteps : Math.max(1, Math.min(maxStepsLimit, Math.trunc(input.maxSteps)));

    const { job, created } = this.store.createJob({
      city: this.city,
      asker,
      owner,
      role,
      ...(profileId !== undefined ? { profile: profileId } : {}),
      ...(effectiveUses !== undefined ? { uses: effectiveUses } : {}),
      ...(bot !== undefined ? { bot } : {}),
      ...(plugins !== undefined ? { plugins } : {}),
      ...(pluginSchemas !== undefined ? { pluginSchemas } : {}),
      ...(cleanClientId !== undefined ? { clientId: cleanClientId } : {}),
      ask,
      slot,
      think,
      sandboxAllowed: sandboxRequested,
      ...(maxSteps !== undefined ? { maxSteps } : {}),
      ...(initialTaint.kind === "readers" ? { taint: initialTaint } : {}),
      ...(branchedPlan ? { plan: branchedPlan } : {}),
      ...(branchedDeliverables ? { deliverables: branchedDeliverables } : {}),
      messages: initialMessages,
      now: this.now(),
    });

    if (created) {
      if (input.tainted === true) {
        const observed = this.taint.observe(job.id, { by: asker, type: "me/device-plugin" });
        this.store.setJobTaint(job.id, observed);
      }
      if (initialTaint.kind === "readers") {
        this.taint.hydrate(job.id, initialTaint);
        this.store.setJobTaint(job.id, initialTaint);
      }
      try {
        this.assertCapacity(owner);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.store.updateJob(job.id, { state: "failed", error: message, updatedAt: this.now() });
        this.store.appendEvent(job.id, "error", { error: message }, this.now());
        throw err;
      }
      if (branchArchive || stagedFiles.length > 0) {
        this.pendingBootstraps.set(job.id, {
          ...(branchArchive ? { branchArchive } : {}),
          stagedFiles,
        });
      }
      this.schedule(job.id, asker, owner);
    }
    return {
      job: job.id,
      state: job.state,
      ...(job.bot !== undefined ? { bot: job.bot } : {}),
      owner: job.owner,
      role: job.role,
      ...(job.profile !== undefined ? { profile: job.profile } : {}),
    };
  }

  get(asker: string, jobId: string, after = 0): { readonly job: AgentJobRow; readonly events: readonly AgentEventRow[] } {
    const job = this.requireAccessible(asker, jobId);
    const events = this.store.eventsAfter(job.id, Math.max(0, Math.trunc(after)));
    return { job, events };
  }

  list(asker: string, limit = 20, requestedOwner?: string, bot?: string): readonly AgentJobRow[] {
    const ownerDid = resolveJobOwner(this.city, asker, requestedOwner, this.isCoordinator);
    const clamped = Math.max(1, Math.min(100, Math.trunc(limit)));
    return this.store.listJobsForOwner(this.city, ownerDid, clamped, bot);
  }

  checkpointsList(asker: string, jobId: string): { readonly job: string; readonly checkpoints: readonly CheckpointRecord[] } {
    const job = this.requireAccessible(asker, jobId);
    const stored = job.checkpoints.length > 0 ? job.checkpoints : this.checkpoints.list(this.city, job.owner, job.id);
    return { job: job.id, checkpoints: stored };
  }

  async restore(
    asker: string,
    input: RestoreJobInput,
  ): Promise<{ readonly job: string; readonly state: AgentJobState; readonly restoredSeq: number }> {
    this.assertEnabled();
    const job = this.requireAccessible(asker, input.job);
    const active = this.active.get(job.id);
    if ((active && !active.stopped) || job.state === "running") {
      throw new SvcFailure("busy", "stop the running job before restoring a checkpoint");
    }
    const seq = Math.trunc(input.seq);
    if (!Number.isInteger(seq) || seq < 1) {
      throw new SvcFailure("bad", "seq must be a positive integer");
    }

    let archiveBytes: Uint8Array | undefined;
    try {
      archiveBytes = this.checkpoints.load(this.city, job.owner, job.id, seq);
    } catch (err) {
      throw new SvcFailure("bad", err instanceof Error ? err.message : "checkpoint integrity check failed");
    }
    if (!archiveBytes) {
      throw new SvcFailure("none", `no checkpoint ${seq} on job ${job.id}`);
    }

    const snap = this.store.getCheckpointState(job.id, seq) ?? parseFallbackSnapshot(archiveBytes);
    const sandbox = this.getSandbox();
    const includeSandbox = job.sandboxAllowed && readLive(this.limits.sandboxEnabled) && sandbox !== undefined;
    const allowNet = this.taint.current(job.id).kind === "readers" || job.taint.kind === "readers" ? false : undefined;
    if (snap?.workspaceArchive && includeSandbox && sandbox?.importWorkspace) {
      await sandbox.importWorkspace(job.id, archiveBytes, this.readSandboxTimeoutMs(), undefined, allowNet);
      this.liveSandboxSessions.add(job.id);
    }

    const baseMessages = snap ? [...snap.messages] : [...job.messages];
    const basePlan = snap ? [...snap.plan] : [...job.plan];
    const baseDeliverables = snap ? [...snap.deliverables] : [...job.deliverables];
    const followUpAsk = input.ask?.trim();
    const now = this.now();

    if (followUpAsk) {
      const maxChars = readLive(this.limits.maxChars);
      if (followUpAsk.length > maxChars) {
        throw new SvcFailure("big", `ask has more than ${maxChars} characters`);
      }
      this.assertCapacity(job.owner);
      this.meter.check(job.owner, 1);
      const nextMessages: StoredMessage[] = [...baseMessages, { role: "user", content: followUpAsk }];
      this.store.updateJob(job.id, {
        state: "queued",
        text: null,
        error: null,
        pending: null,
        question: null,
        plan: basePlan,
        deliverables: baseDeliverables,
        messages: nextMessages,
        updatedAt: now,
      });
      this.store.appendEvent(job.id, "checkpoint", { restoredSeq: seq }, now);
      this.store.appendEvent(job.id, "user", { text: followUpAsk, restoredSeq: seq }, now);
      this.schedule(job.id, asker, job.owner, { piPrompt: followUpAsk });
      return { job: job.id, state: "queued", restoredSeq: seq };
    }

    this.store.updateJob(job.id, {
      state: "done",
      text: snap?.text ?? job.text ?? null,
      error: null,
      pending: null,
      question: null,
      plan: basePlan,
      deliverables: baseDeliverables,
      messages: baseMessages,
      updatedAt: now,
    });
    this.store.appendEvent(job.id, "checkpoint", { restoredSeq: seq }, now);
    return { job: job.id, state: "done", restoredSeq: seq };
  }

  approve(asker: string, input: ApproveJobInput): { readonly job: string; readonly state: AgentJobState } {
    this.assertEnabled();
    const job = this.requireAccessible(asker, input.job);
    if (job.state !== "waiting_approval" || !job.pending) {
      throw new SvcFailure("bad", "job is not waiting for approval");
    }
    if (job.pending.callId !== input.callId) {
      throw new SvcFailure("bad", `callId ${input.callId} does not match pending approval ${job.pending.callId}`);
    }

    let patchedInput = job.pending.input;
    let extractedAnswer: string | undefined;

    if (job.pending.tool === "ask_owner") {
      let baseArgs: Record<string, unknown> = {};
      try {
        baseArgs = parseToolArgs(job.pending.input);
      } catch {
        baseArgs = {};
      }
      if (input.allow && input.input !== undefined) {
        const rawTrimmed = input.input.trim();
        let parsedOverride: unknown;
        try {
          parsedOverride = JSON.parse(rawTrimmed);
        } catch {
          parsedOverride = rawTrimmed;
        }
        if (typeof parsedOverride === "string") {
          extractedAnswer = parsedOverride;
          patchedInput = JSON.stringify({ ...baseArgs, answer: parsedOverride });
        } else {
          const obj = asObject(parsedOverride);
          if (!obj) throw new SvcFailure("bad", "question answer must be a JSON object or string");
          const ans =
            typeof obj.answer === "string"
              ? obj.answer
              : typeof obj.choice === "string"
                ? obj.choice
                : typeof obj.selected === "string"
                  ? obj.selected
                  : typeof obj.text === "string"
                    ? obj.text
                    : "";
          extractedAnswer = ans;
          patchedInput = JSON.stringify({ ...baseArgs, ...obj });
        }
      }
    } else if (input.allow && input.input !== undefined) {
      try {
        parseToolArgs(input.input);
      } catch (err) {
        throw new SvcFailure("bad", err instanceof Error ? err.message : "invalid override input JSON");
      }
      patchedInput = input.input;
    }

    this.assertCapacity(job.owner);
    this.meter.check(job.owner, 1);

    const decision: PendingApproval = {
      ...job.pending,
      input: patchedInput,
    };
    const now = this.now();
    this.store.appendEvent(
      job.id,
      "approval_res",
      {
        callId: decision.callId,
        tool: decision.tool,
        allow: input.allow,
        ...(extractedAnswer !== undefined ? { answer: extractedAnswer } : {}),
      },
      now,
    );
    this.store.updateJob(job.id, { state: "queued", pending: null, question: null, updatedAt: now });
    const resumePiPrompt =
      this.inVmPiJobs.has(job.id) && decision.tool === "ask_owner"
        ? input.allow
          ? `Owner answered your question: ${extractedAnswer ?? "Approved"}`
          : "Owner declined the question; proceed with the safest default."
        : undefined;
    this.schedule(job.id, asker, job.owner, {
      decision,
      allow: input.allow,
      ...(resumePiPrompt ? { piPrompt: resumePiPrompt } : {}),
    });
    return { job: job.id, state: "queued" };
  }

  say(asker: string, jobId: string, rawText: string): { readonly job: string; readonly state: AgentJobState } {
    const text = rawText.trim();
    if (!text) throw new SvcFailure("bad", "give non-empty text");
    const job = this.requireAccessible(asker, jobId);
    if (job.state === "waiting_approval") {
      throw new SvcFailure("bad", "job is waiting for approval; approve or stop it first");
    }
    const active = this.active.get(job.id);
    const now = this.now();
    if (active && !active.stopped) {
      active.steers.push(text);
      this.store.appendEvent(job.id, "steer", { text }, now);
      return { job: job.id, state: job.state };
    }
    this.assertEnabled();
    this.assertCapacity(job.owner);
    this.meter.check(job.owner, 1);
    const nextMessages: StoredMessage[] = [...job.messages, { role: "user", content: text }];
    this.store.appendEvent(job.id, "user", { text }, now);
    this.store.updateJob(job.id, {
      state: "queued",
      text: null,
      error: null,
      messages: nextMessages,
      updatedAt: now,
    });
    this.schedule(job.id, asker, job.owner, { piPrompt: text });
    return { job: job.id, state: "queued" };
  }

  stop(asker: string, jobId: string): { readonly job: string; readonly state: AgentJobState } {
    const job = this.requireAccessible(asker, jobId);
    const active = this.active.get(job.id);
    if (active) {
      active.stopped = true;
      active.controller.abort(new Error("stopped by user"));
    }
    this.gate?.revokeJob(job.id);
    this.releaseJobSession(job.id);
    if (job.state === "done" || job.state === "stopped" || job.state === "failed") {
      return { job: job.id, state: job.state };
    }
    const now = this.now();
    this.store.updateJob(job.id, { state: "stopped", pending: null, question: null, updatedAt: now });
    this.store.appendEvent(job.id, "stopped", { reason: "stopped by user" }, now);
    return { job: job.id, state: "stopped" };
  }

  async drain(): Promise<void> {
    await Promise.allSettled([...this.active.values()].map((run) => run.promise));
  }

  dispose(): void {
    this.disposed = true;
    for (const [jobId, run] of this.active) {
      run.stopped = true;
      run.controller.abort(new Error("host shutting down"));
      this.gate?.revokeJob(jobId);
    }
    const sandbox = this.getSandbox();
    if (sandbox?.dispose) {
      void sandbox.dispose().catch(() => undefined);
    }
  }

  private releaseJobSession(jobId: string): void {
    this.pendingBootstraps.delete(jobId);
    this.liveSandboxSessions.delete(jobId);
    this.inVmPiJobs.delete(jobId);
    this.taint.deleteSession(jobId);
    const sandbox = this.getSandbox();
    if (sandbox?.closeSession) {
      void sandbox.closeSession(jobId).catch(() => undefined);
    }
    this.onJobClosed?.(jobId);
  }

  private assertEnabled(): void {
    if (!readLive(this.limits.enabled)) throw new SvcFailure("busy", "agent service is paused by operator");
  }

  private assertCapacity(owner: string): void {
    const maxTotal = readLive(this.limits.running);
    const maxPerPerson = readLive(this.limits.maxPerPerson);
    let total = 0;
    let mine = 0;
    for (const run of this.active.values()) {
      if (run.stopped) continue;
      total++;
      if (run.owner === owner) mine++;
    }
    if (total >= maxTotal || mine >= maxPerPerson) {
      throw new SvcFailure("busy", "too many agent jobs running; wait for one to finish");
    }
  }

  private requireAccessible(asker: string, jobId: string): AgentJobRow {
    const job = this.store.getJobInCity(this.city, jobId);
    if (!job || !canAccessJob(this.city, asker, job.owner, this.isCoordinator)) {
      throw new SvcFailure("none", `no agent job ${jobId}`);
    }
    return job;
  }

  private schedule(
    jobId: string,
    asker: string,
    owner: string,
    resume?: {
      readonly decision?: PendingApproval;
      readonly allow?: boolean;
      readonly piPrompt?: string;
    },
  ): void {
    const controller = new AbortController();
    const run: ActiveRun = {
      asker,
      owner,
      controller,
      startedAt: this.now(),
      steers: [],
      stopped: false,
      promise: Promise.resolve(),
    };
    this.active.set(jobId, run);
    run.promise = Promise.resolve()
      .then(() => this.runLoop(jobId, run, resume))
      .finally(() => {
        if (this.active.get(jobId) === run) this.active.delete(jobId);
      });
  }

  private async saveJobCheckpoint(
    jobId: string,
    label: string,
    messages: readonly StoredMessage[],
    text: string | undefined,
    signal?: AbortSignal,
  ): Promise<CheckpointRecord | undefined> {
    const current = this.store.getJob(jobId);
    if (!current) return undefined;
    const sandbox = this.getSandbox();
    const useWorkspaceExport =
      this.liveSandboxSessions.has(jobId) &&
      current.sandboxAllowed &&
      readLive(this.limits.sandboxEnabled) &&
      sandbox?.exportWorkspace !== undefined;

    let archiveBytes: Uint8Array;
    let workspaceArchive = false;
    const allowNet = this.taint.current(jobId).kind === "readers" || current.taint.kind === "readers" ? false : undefined;
    if (useWorkspaceExport && sandbox?.exportWorkspace) {
      try {
        archiveBytes = await sandbox.exportWorkspace(jobId, this.readSandboxTimeoutMs(), signal, allowNet);
        workspaceArchive = true;
      } catch {
        archiveBytes = encodeFallbackSnapshot({
          messages,
          plan: current.plan,
          deliverables: current.deliverables,
          ...(text !== undefined ? { text } : {}),
        });
      }
    } else {
      archiveBytes = encodeFallbackSnapshot({
        messages,
        plan: current.plan,
        deliverables: current.deliverables,
        ...(text !== undefined ? { text } : {}),
      });
    }

    const now = this.now();
    const record = this.checkpoints.save(this.city, current.owner, jobId, label, archiveBytes, now);
    this.store.saveCheckpointState(jobId, record.seq, {
      messages,
      plan: current.plan,
      deliverables: current.deliverables,
      ...(text !== undefined ? { text } : {}),
      workspaceArchive,
    });
    const nextCheckpoints = [...current.checkpoints, record];
    this.store.updateJob(jobId, { checkpoints: nextCheckpoints, updatedAt: now });
    this.store.appendEvent(jobId, "checkpoint", { seq: record.seq, label: record.label, bytes: record.bytes, sha256: record.sha256 }, now);
    return record;
  }

  private async prepareWorkspaceSession(job: AgentJobRow, signal: AbortSignal): Promise<void> {
    const sandbox = this.getSandbox();
    const includeSandbox = job.sandboxAllowed && readLive(this.limits.sandboxEnabled) && sandbox !== undefined;
    if (!includeSandbox || !sandbox) return;

    const timeoutMs = this.readSandboxTimeoutMs();
    const allowNet = this.taint.current(job.id).kind === "readers" || job.taint.kind === "readers" ? false : undefined;
    const stageWorkspaceFiles = async (files: readonly SandboxStagedFile[]): Promise<void> => {
      if (files.length === 0) return;
      if (sandbox.stageFiles) {
        await sandbox.stageFiles(job.id, files, timeoutMs, signal, allowNet);
      } else {
        for (const file of files) {
          const b64 = Buffer.from(file.bytes).toString("base64");
          await sandbox.exec({
            language: "sh",
            code: `mkdir -p "/workspace/$(dirname '${file.path}')" && printf %s '${b64}' | base64 -d > "/workspace/${file.path}"`,
            timeoutMs,
            signal,
            sessionId: job.id,
            cwd: "/workspace",
            ...(allowNet === false ? { allowNet: false } : {}),
          });
        }
      }
      this.liveSandboxSessions.add(job.id);
    };

    const bootstrap = this.pendingBootstraps.get(job.id);
    if (bootstrap) {
      this.pendingBootstraps.delete(job.id);
      if (bootstrap.branchArchive && sandbox.importWorkspace) {
        await sandbox.importWorkspace(job.id, bootstrap.branchArchive, timeoutMs, signal, allowNet);
        this.liveSandboxSessions.add(job.id);
      }
      await stageWorkspaceFiles(bootstrap.stagedFiles);
      return;
    }

    if (this.liveSandboxSessions.has(job.id)) {
      if (sandbox.resumeSession) {
        await sandbox.resumeSession(job.id).catch(() => undefined);
      }
      return;
    }

    const lastCkpt = job.checkpoints[job.checkpoints.length - 1];
    if (lastCkpt && sandbox.importWorkspace) {
      const snap = this.store.getCheckpointState(job.id, lastCkpt.seq);
      if (snap?.workspaceArchive) {
        const archive = this.checkpoints.load(this.city, job.owner, job.id, lastCkpt.seq);
        if (archive) {
          await sandbox.importWorkspace(job.id, archive, timeoutMs, signal, allowNet);
          this.liveSandboxSessions.add(job.id);
          return;
        }
      }
    }

    if (job.pluginSchemas !== undefined) {
      await stageWorkspaceFiles([
        {
          path: ".pol/plugins.json",
          bytes: new Uint8Array(Buffer.from(job.pluginSchemas, "utf8")),
        },
      ]);
    }
  }

  private shouldUseInVmPi(job: AgentJobRow): string | undefined {
    const useInVm = this.limits.useInVmPi === undefined ? false : readLive(this.limits.useInVmPi);
    if (!useInVm || !this.gate || !this.getPublicGateUrl) return undefined;
    const sandbox = this.getSandbox();
    const includeSandbox = job.sandboxAllowed && readLive(this.limits.sandboxEnabled) && sandbox !== undefined;
    if (!includeSandbox) return undefined;
    const gateUrl = this.getPublicGateUrl();
    if (!isReachablePublicHttpsGate(gateUrl)) return undefined;
    return gateUrl;
  }

  private async parkJobForApproval(
    jobId: string,
    paused: PendingApproval,
    messages: readonly StoredMessage[],
    stepsUsed: number,
    tokensUsed: number,
    model: string | undefined,
    signal: AbortSignal,
    question?: OwnerQuestion,
  ): Promise<void> {
    this.store.updateJob(jobId, {
      state: "waiting_approval",
      ...(model !== undefined ? { model } : {}),
      stepsUsed,
      tokensUsed,
      pending: paused,
      question: question ?? null,
      messages,
      updatedAt: this.now(),
    });
    await this.saveJobCheckpoint(jobId, `Paused: ${paused.tool}`, messages, undefined, signal);
    if (this.liveSandboxSessions.has(jobId)) {
      await this.getSandbox()
        ?.pauseSession?.(jobId)
        .catch(() => undefined);
    }
  }

  private async completeJobDone(
    jobId: string,
    text: string,
    messages: readonly StoredMessage[],
    stepsUsed: number,
    tokensUsed: number,
    model: string | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    const now = this.now();
    this.store.updateJob(jobId, {
      state: "done",
      ...(model !== undefined ? { model } : {}),
      stepsUsed,
      tokensUsed,
      text,
      pending: null,
      question: null,
      messages,
      updatedAt: now,
    });
    await this.saveJobCheckpoint(jobId, "Turn complete", messages, text, signal);
    this.store.appendEvent(jobId, "done", { text, steps: stepsUsed, tokens: tokensUsed }, this.now());
    if (this.closeSandboxOnDone && this.liveSandboxSessions.has(jobId)) {
      this.liveSandboxSessions.delete(jobId);
      await this.getSandbox()
        ?.closeSession?.(jobId)
        .catch(() => undefined);
    }
  }

  private async runLoop(
    jobId: string,
    run: ActiveRun,
    resume?: {
      readonly decision?: PendingApproval;
      readonly allow?: boolean;
      readonly piPrompt?: string;
    },
  ): Promise<void> {
    let job = this.store.getJob(jobId);
    if (!job) return;
    if (run.stopped || this.disposed || job.state === "stopped") return;

    this.store.updateJob(jobId, { state: "running", updatedAt: this.now() });
    let messages: StoredMessage[] = [...job.messages];
    if (job.taint.kind === "readers") {
      this.taint.hydrate(jobId, job.taint);
    }
    this.rehydrateTaint(jobId, messages);
    let stepsUsed = job.stepsUsed;
    let tokensUsed = job.tokensUsed;
    let model = job.model;

    try {
      await this.prepareWorkspaceSession(job, run.controller.signal);

      const gateUrl = this.shouldUseInVmPi(job);
      const sandbox = this.getSandbox();
      const profileSpec = job.profile ? AI_CAPABILITY_PROFILES[job.profile] : undefined;
      if (gateUrl && this.gate && sandbox && (!resume?.decision || this.inVmPiJobs.has(jobId))) {
        const hostStepCap = readLive(this.limits.maxSteps);
        const stepCap = job.maxSteps !== undefined ? Math.min(job.maxSteps, hostStepCap) : hostStepCap;
        const tokenCap = profileSpec
          ? Math.max(readLive(this.limits.maxTokensPerJob), profileSpec.budget.maxTokensPerJob)
          : readLive(this.limits.maxTokensPerJob);
        const defaultStepTokens = profileSpec
          ? Math.max(readLive(this.limits.defaultStepTokens), profileSpec.budget.stepTokens)
          : readLive(this.limits.defaultStepTokens);
        const currentJobForGate = job;
        const allowedToolSet = new Set(
          this.tools
            .list(true)
            .filter((t) => isToolAllowedForJob(t, currentJobForGate, true))
            .map((t) => t.name),
        );
        const systemMsg = messages.find((m) => m.role === "system")?.content ?? buildRoleSystemPrompt(job.role);
        const lastUser = [...messages].reverse().find((m) => m.role === "user")?.content ?? job.ask;
        const promptForPi = resume?.piPrompt ?? lastUser;

        const gateSession: GateRunSession = {
          jobId,
          city: this.city,
          asker: run.asker,
          owner: job.owner,
          ...(job.plugins !== undefined ? { plugins: job.plugins } : {}),
          ...(job.pluginSchemas !== undefined ? { pluginSchemas: job.pluginSchemas } : {}),
          allowedTools: allowedToolSet,
          ...(this.isFn ? { is: this.isFn } : {}),
          slot: parseSlot(job.slot),
          think: job.think,
          ...(profileSpec ? { timeoutMs: profileSpec.budget.timeoutMs } : {}),
          stepCap,
          tokenCap,
          defaultStepTokens,
          signal: run.controller.signal,
          stepsUsed,
          tokensUsed,
          ...(model !== undefined ? { model } : {}),
          onPlanUpdated: (steps) => {
            const at = this.now();
            this.store.updateJob(jobId, { plan: steps, updatedAt: at });
            this.store.appendEvent(jobId, "plan", { steps }, at);
          },
          onDeliverableAdded: async (deliverable) => {
            const cur = this.store.getJob(jobId);
            const nextList = [...(cur?.deliverables ?? []), deliverable];
            const at = this.now();
            this.store.updateJob(jobId, { deliverables: nextList, updatedAt: at });
            this.store.appendEvent(jobId, "deliverable", deliverable, at);
            await this.saveJobCheckpoint(jobId, `Deliverable: ${deliverable.title}`, messages, undefined, run.controller.signal);
          },
        };

        const piAllowNet = this.taint.current(jobId).kind === "readers" || job.taint.kind === "readers" ? false : undefined;
        this.liveSandboxSessions.add(jobId);
        const piRes = await runPiInSandbox({
          gate: this.gate,
          gateUrl,
          sandbox,
          store: this.store,
          session: gateSession,
          systemPrompt: systemMsg,
          prompt: promptForPi,
          timeoutMs: readLive(this.limits.wallTimeMs),
          ...(piAllowNet === false ? { allowNet: false } : {}),
          now: this.now,
        });

        if (!piRes.missingPiBinary) {
          this.inVmPiJobs.add(jobId);
          stepsUsed = piRes.stepsUsed;
          tokensUsed = piRes.tokensUsed;
          model = piRes.model ?? model;

          if (piRes.parkedApproval) {
            await this.parkJobForApproval(
              jobId,
              piRes.parkedApproval.pending,
              messages,
              stepsUsed,
              tokensUsed,
              model,
              run.controller.signal,
              piRes.parkedApproval.question,
            );
            return;
          }

          if (piRes.error) {
            throw new SvcFailure("busy", piRes.error);
          }

          messages.push({ role: "assistant", content: piRes.text });
          await this.completeJobDone(jobId, piRes.text, messages, stepsUsed, tokensUsed, model, run.controller.signal);
          return;
        }
      }

      if (resume?.decision) {
        const paused = await this.executeToolCalls(
          job,
          run,
          messages,
          [
            {
              id: resume.decision.callId,
              name: resume.decision.tool,
              arguments: resume.decision.input,
            },
            ...resume.decision.remainingCalls,
          ],
          { callId: resume.decision.callId, allow: resume.allow === true },
        );
        if (paused) {
          await this.parkJobForApproval(
            jobId,
            paused.pending,
            messages,
            stepsUsed,
            tokensUsed,
            model,
            run.controller.signal,
            paused.question,
          );
          return;
        }
        this.store.updateJob(jobId, { messages, updatedAt: this.now() });
      }

      while (true) {
        if (run.stopped || this.disposed) {
          this.finishStopped(jobId, messages, stepsUsed, tokensUsed, model, "stopped");
          return;
        }
        if (!readLive(this.limits.enabled)) {
          this.finishStopped(jobId, messages, stepsUsed, tokensUsed, model, "paused by operator");
          return;
        }
        const wallTimeMs = readLive(this.limits.wallTimeMs);
        if (this.now() - run.startedAt >= wallTimeMs) {
          this.finishStopped(jobId, messages, stepsUsed, tokensUsed, model, "wall time limit reached");
          return;
        }
        const hostStepCap = readLive(this.limits.maxSteps);
        const stepCap = job.maxSteps !== undefined ? Math.min(job.maxSteps, hostStepCap) : hostStepCap;
        if (stepsUsed >= stepCap) {
          this.finishStopped(jobId, messages, stepsUsed, tokensUsed, model, "step limit reached");
          return;
        }
        const activeProfileSpec = job.profile ? AI_CAPABILITY_PROFILES[job.profile] : undefined;
        const tokenCap = activeProfileSpec
          ? Math.max(readLive(this.limits.maxTokensPerJob), activeProfileSpec.budget.maxTokensPerJob)
          : readLive(this.limits.maxTokensPerJob);
        if (tokensUsed >= tokenCap) {
          this.finishStopped(jobId, messages, stepsUsed, tokensUsed, model, "token limit reached");
          return;
        }

        if (run.steers.length > 0) {
          const steers = run.steers.splice(0, run.steers.length);
          for (const steer of steers) messages.push({ role: "user", content: steer });
        }

        this.meter.check(job.owner, 1);

        const maxMessages = readLive(this.limits.maxMessages);
        const maxChars = activeProfileSpec
          ? Math.max(readLive(this.limits.maxChars), activeProfileSpec.budget.maxChars)
          : readLive(this.limits.maxChars);
        messages = condenseMessages(messages, maxMessages, maxChars);

        const includeSandbox =
          job.sandboxAllowed &&
          (job.uses === undefined || job.uses.includes("sandbox")) &&
          readLive(this.limits.sandboxEnabled) &&
          this.getSandbox() !== undefined;
        const currentJobForStep = job;
        const activeTools = this.tools.list(includeSandbox).filter((t) => isToolAllowedForJob(t, currentJobForStep, includeSandbox));
        const openAiTools = activeTools.length > 0 ? activeTools.map(toOpenAiTool) : undefined;
        const baseStepTokens = activeProfileSpec
          ? Math.max(readLive(this.limits.defaultStepTokens), activeProfileSpec.budget.stepTokens)
          : readLive(this.limits.defaultStepTokens);
        const stepBudget = Math.min(baseStepTokens, Math.max(1, tokenCap - tokensUsed));

        const answer = await this.callModel(job, {
          messages,
          slot: parseSlot(job.slot),
          maxTokens: stepBudget,
          think: job.think,
          ...(openAiTools ? { tools: openAiTools } : {}),
          ...(activeProfileSpec ? { timeoutMs: activeProfileSpec.budget.timeoutMs } : {}),
          user: createHash("sha256").update(`${this.city}${job.owner}`).digest("hex").slice(0, 16),
        });

        stepsUsed += 1;
        model = answer.model;
        const used = answer.tokens > 0 ? answer.tokens : estimateTokens(messages, answer.text);
        tokensUsed += used;
        this.meter.add(job.owner, used);

        const calls = parseToolCalls(answer.calls);
        const assistantMessage: StoredMessage = {
          role: "assistant",
          content: answer.text,
          ...(answer.calls && answer.calls.length > 0 ? { tool_calls: answer.calls } : {}),
        };
        messages.push(assistantMessage);

        this.store.appendEvent(
          jobId,
          "assistant",
          { step: stepsUsed, text: answer.text, model: answer.model, tokens: used, calls: calls.length },
          this.now(),
        );

        if (calls.length === 0) {
          await this.completeJobDone(jobId, answer.text, messages, stepsUsed, tokensUsed, model, run.controller.signal);
          return;
        }

        const paused = await this.executeToolCalls(job, run, messages, calls);
        if (paused) {
          await this.parkJobForApproval(
            jobId,
            paused.pending,
            messages,
            stepsUsed,
            tokensUsed,
            model,
            run.controller.signal,
            paused.question,
          );
          return;
        }

        this.store.updateJob(jobId, {
          model,
          stepsUsed,
          tokensUsed,
          messages,
          updatedAt: this.now(),
        });

        job = this.store.getJob(jobId) ?? job;
      }
    } catch (err) {
      if (run.stopped || this.disposed) {
        this.finishStopped(jobId, messages, stepsUsed, tokensUsed, model, "stopped");
        return;
      }
      const failure = err instanceof SvcFailure ? err : asFailure(err, this.useHub() ? undefined : this.keys);
      const now = this.now();
      this.store.updateJob(jobId, {
        state: "failed",
        ...(model !== undefined ? { model } : {}),
        stepsUsed,
        tokensUsed,
        error: failure.message,
        pending: null,
        question: null,
        messages,
        updatedAt: now,
      });
      this.store.appendEvent(jobId, "error", { word: failure.word, error: failure.message }, now);
      this.releaseJobSession(jobId);
    }
  }

  private async executeToolCalls(
    job: AgentJobRow,
    run: ActiveRun,
    messages: StoredMessage[],
    calls: readonly ToolCallItem[],
    preApproved?: { readonly callId: string; readonly allow: boolean },
  ): Promise<{ readonly pending: PendingApproval; readonly question?: OwnerQuestion } | undefined> {
    const includeSandbox = job.sandboxAllowed && readLive(this.limits.sandboxEnabled) && this.getSandbox() !== undefined;
    const toolCtx: ToolRunContext = {
      city: this.city,
      asker: run.asker,
      owner: job.owner,
      jobId: job.id,
      signal: run.controller.signal,
      includeSandbox,
      ...(job.plugins !== undefined ? { allowedPlugins: job.plugins } : {}),
      ...(this.isFn ? { is: this.isFn } : {}),
      getTaint: () => this.taint.current(job.id),
      onPlanUpdated: (steps) => {
        const at = this.now();
        this.store.updateJob(job.id, { plan: steps, updatedAt: at });
        this.store.appendEvent(job.id, "plan", { steps }, at);
      },
      onDeliverableAdded: async (deliverable) => {
        const current = this.store.getJob(job.id);
        const nextDeliverables = [...(current?.deliverables ?? []), deliverable];
        const at = this.now();
        this.store.updateJob(job.id, { deliverables: nextDeliverables, updatedAt: at });
        this.store.appendEvent(job.id, "deliverable", deliverable, at);
        await this.saveJobCheckpoint(job.id, `Deliverable: ${deliverable.title}`, messages, undefined, run.controller.signal);
      },
      ...(this.keepBlob ? { keepBlob: this.keepBlob } : {}),
      ...(this.drawIllustration ? { drawIllustration: this.drawIllustration } : {}),
      now: this.now,
    };

    for (let i = 0; i < calls.length; i++) {
      if (run.stopped || this.disposed) return undefined;
      const call = calls[i];
      if (!call) continue;

      if (i > 0 && run.steers.length > 0) {
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify({ skipped: true, reason: "interrupted by user steering message" }),
        });
        continue;
      }

      const tool = this.tools.get(call.name);
      if (!tool) {
        const result = { error: `unknown tool: ${call.name}` };
        this.store.appendEvent(job.id, "tool_result", { callId: call.id, tool: call.name, result }, this.now());
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
        continue;
      }

      if (!isToolAllowedForJob(tool, job, includeSandbox)) {
        const result = { error: `${call.name} is disabled by this job's capability profile` };
        this.store.appendEvent(job.id, "tool_result", { callId: call.id, tool: call.name, result }, this.now());
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
        continue;
      }

      let parsedArgs: Record<string, unknown>;
      try {
        parsedArgs = parseToolArgs(call.arguments);
      } catch (err) {
        const result = { error: err instanceof Error ? err.message : "invalid tool JSON arguments" };
        this.store.appendEvent(job.id, "tool_result", { callId: call.id, tool: call.name, result }, this.now());
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
        continue;
      }

      const matchedDecision = preApproved && preApproved.callId === call.id ? preApproved : undefined;
      if (matchedDecision && !matchedDecision.allow) {
        const result = { denied: true, reason: "user rejected tool execution" };
        this.store.appendEvent(job.id, "tool_result", { callId: call.id, tool: call.name, result }, this.now());
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
        continue;
      }

      const flow = checkToolDestinationFlow(tool, parsedArgs, toolCtx, this.taint.current(job.id));
      if (!flow.ok) {
        const result = {
          blocked: true,
          code: flow.code,
          error: flow.reason,
          taintSources: [...flow.sources],
        };
        this.store.appendEvent(job.id, "tool_result", { callId: call.id, tool: call.name, result }, this.now());
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
        continue;
      }

      if (!matchedDecision && needsToolApproval(tool, parsedArgs, toolCtx)) {
        const pending: PendingApproval = {
          callId: call.id,
          tool: call.name,
          input: JSON.stringify(parsedArgs),
          remainingCalls: calls.slice(i + 1),
        };
        if (pending.tool === "ask_owner") {
          const prompt = typeof parsedArgs.prompt === "string" ? parsedArgs.prompt.trim() : "";
          const rawOpts = asArray(parsedArgs.options) ?? [];
          const options = rawOpts.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((s) => s.trim());
          const question: OwnerQuestion = { callId: pending.callId, prompt, options };
          const at = this.now();
          this.store.appendEvent(job.id, "question", question, at);
          this.store.appendEvent(
            job.id,
            "approval_req",
            {
              callId: pending.callId,
              tool: pending.tool,
              input: pending.input,
              question,
            },
            at,
          );
          return { pending, question };
        }

        const draftPreview =
          pending.tool === "propose_draft" ? buildProposedDraft(parsedArgs, toolCtx, this.taint.current(job.id)) : undefined;
        this.store.appendEvent(
          job.id,
          "approval_req",
          {
            callId: pending.callId,
            tool: pending.tool,
            input: pending.input,
            ...(draftPreview ? { draft: draftPreview } : {}),
          },
          this.now(),
        );
        return { pending };
      }

      if (
        includeSandbox &&
        (tool.requiresSandbox === true ||
          call.name === "sandbox_exec" ||
          (call.name === "draw_illustration" && typeof parsedArgs.outputPath === "string" && parsedArgs.outputPath.trim() !== ""))
      ) {
        this.liveSandboxSessions.add(job.id);
      }

      this.store.appendEvent(job.id, "tool_call", { callId: call.id, tool: call.name, input: parsedArgs }, this.now());
      let result: unknown;
      try {
        result = await tool.execute(parsedArgs, toolCtx);
      } catch (err) {
        if (err instanceof TaintFlowError) {
          result = {
            blocked: true,
            code: err.code,
            error: err.message,
            taintSources: [...err.sources],
          };
        } else {
          result = { error: err instanceof Error ? err.message : String(err) };
        }
      }
      this.store.appendEvent(job.id, "tool_result", { callId: call.id, tool: call.name, result }, this.now());
      messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
    }
    return undefined;
  }

  private rehydrateTaint(jobId: string, messages: readonly StoredMessage[]): void {
    for (const msg of messages) {
      if (msg.role !== "tool" || !msg.content) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(msg.content);
      } catch {
        continue;
      }
      const obj = asObject(parsed);
      if (!obj) continue;
      if (obj.found === true && typeof obj.by === "string" && typeof obj.type === "string") {
        const bodyObj = asObject(obj.body);
        this.taint.observe(jobId, {
          by: obj.by,
          type: obj.type,
          ...(bodyObj ? { body: bodyObj } : {}),
        });
      }
      const records = asArray(obj.records);
      if (records) {
        for (const item of records) {
          const rec = asObject(item);
          if (!rec || typeof rec.by !== "string" || typeof rec.type !== "string") continue;
          const bodyObj = asObject(rec.body);
          this.taint.observe(jobId, {
            by: rec.by,
            type: rec.type,
            ...(bodyObj ? { body: bodyObj } : {}),
          });
        }
      }
    }
  }

  private finishStopped(
    jobId: string,
    messages: readonly StoredMessage[],
    stepsUsed: number,
    tokensUsed: number,
    model: string | undefined,
    reason: string,
  ): void {
    const existing = this.store.getJob(jobId);
    if (existing?.state === "stopped") return;
    const now = this.now();
    this.store.updateJob(jobId, {
      state: "stopped",
      ...(model !== undefined ? { model } : {}),
      stepsUsed,
      tokensUsed,
      pending: null,
      question: null,
      messages,
      updatedAt: now,
    });
    this.store.appendEvent(jobId, "stopped", { reason }, now);
    this.releaseJobSession(jobId);
  }

  private useHub(): boolean {
    return this.hub !== undefined && this.hub.aiChain("main").length > 0;
  }

  async callModelForJob(jobId: string, req: AgentChatRequest): Promise<AgentChatAnswer> {
    const job = this.store.getJob(jobId);
    return this.callModel(job, req);
  }

  private async callModel(job: AgentJobRow | undefined, req: AgentChatRequest): Promise<AgentChatAnswer> {
    const profileTimeoutMs = job?.profile ? AI_CAPABILITY_PROFILES[job.profile].budget.timeoutMs : undefined;
    const timeoutMs = req.timeoutMs ?? profileTimeoutMs;
    if (this.useHub() && this.hub) {
      const answer = await this.hub.chat({
        messages: req.messages,
        slot: req.slot,
        maxTokens: req.maxTokens,
        think: req.think,
        ...(req.tools ? { tools: req.tools } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        user: req.user,
      });
      return {
        text: answer.text,
        ...(answer.calls ? { calls: asArray(answer.calls) ?? [] } : {}),
        model: answer.model,
        tokens: answer.tokens,
        cut: answer.cut,
      };
    }
    const key = this.keys.need(this.completer.provider);
    const answer = await this.completer.chat(req, key);
    this.keys.worked();
    return answer;
  }
}
