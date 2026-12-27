import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { automaticArticle, cityArticle, recapArticles, recapSource } from "@pol/app-kit";
import { type LiveFields, readLive } from "@pol/boot/config";
import { CORS } from "@pol/boot/http";
import {
  type ActionOutcome,
  type CommandEnv,
  type CommandMeta,
  commandDescriptorOf,
  commandToolsJsonSchema,
  isCommandSpec,
} from "@pol/contract/outcome";
import {
  AGENT_ATTACHMENT_CHUNK_BYTES,
  AGENT_ATTACHMENT_HTTP_STREAM_MAX_BYTES,
  AGENT_ATTACHMENT_INLINE_MAX_BYTES,
  AGENT_ATTACHMENT_MAX_BYTES,
  AGENT_ATTACHMENT_MAX_COUNT,
  CITY_NOTE_LIMITS,
  type DemosCompiledDeliverable,
  type DemosDeviceGrantItem,
  type DemosDeviceWorkStatus,
  type DemosMessageBlock,
  type DemosThreadOrigin,
  description as demosDescription,
  normalizeDemosMessageBlocks,
} from "@pol/contract/svc/demos";
import type {} from "@pol/host";
import type {} from "@pol/host/http";
import type {} from "@pol/host/quota";
import {
  createDemosHttpHandler,
  type DemosInlineAttachment,
  DemosServer,
  type DemosThreadEvent,
  type DemosThreadMessage,
  type DemosThreadState,
  type DemosThreadSummary,
  deepSeekModels,
} from "@pol/srv-demos";
import {
  type AiSubCapability,
  type CallContext,
  CityServiceHub,
  isWho,
  KeyState,
  keyCalls,
  operatedCity,
  provider,
  readKey,
  SvcFailure,
  verifyStoredPass,
  type Who,
} from "@pol/svc-kit";
import { CAP_GRANT_TYPE, Cid, fromJson, isValue, isValueMap, parsePassGrant, toHex, toJson, valueProblem } from "@pol/zu";
import { type Context, Service } from "cordis";
import { BotLists, type CityRoster } from "./bot-lists.ts";
import { type CityWorkService, cityWork } from "./city-work.ts";
import type { Config } from "./config.ts";
import { compileThreadDeliverables } from "./deliverables.ts";
import { assigningEditor, type CityAssigningEditor, cityView } from "./editorial.ts";
import { importLegacyHostAssets } from "./legacy-import.ts";
import { memberOf } from "./member-request.ts";
import {
  createPolMcpConnector,
  type DemosWireContext,
  deliverSignedRecord,
  INTERNAL_UI_SERVICES,
  isPrivateRecordType,
  type RegisteredPluginTool,
  readBodyMap,
  toJsonValue,
} from "./pol-mcp.ts";
import { StagedUploadManager } from "./uploads.ts";
import { billedModels, demosMeter, payerOf } from "./usage.ts";

export { BotLists, type CityAgentEntry, type CityRoster } from "./bot-lists.ts";
export type { CityPracticeReviewInput, CityWorkInput, CityWorkReceipt, CityWorkService } from "./city-work.ts";
export { Config } from "./config.ts";
export type { CityAssigningEditor } from "./editorial.ts";
export { StagedUploadManager, type UploadChunkInput, type UploadChunkResult } from "./uploads.ts";

export interface AgentCommandEnv extends CommandEnv {
  readonly personalJob?: string;
  readonly ownsPersonalJob?: (id: string) => boolean;
  readonly city: string;
  readonly asker: string;
  readonly signal: AbortSignal;
}

export interface AgentToolRegistration {
  readonly publicRead?: boolean;
  readonly personal?: boolean;
  readonly plugin?: string;
  readonly name: string;
  readonly who?: Who;
  readonly capability?: AiSubCapability;
  readonly description?: string;
  readonly parameters?: Record<string, unknown>;
  readonly command?: CommandMeta & {
    run(input: Record<string, unknown>, env: AgentCommandEnv): Promise<ActionOutcome<unknown>>;
  };
  execute?(args: Record<string, unknown>, env: { asker: string }): Promise<unknown>;
}

export class AgentToolsService extends Service {
  private readonly pluginTools: Map<string, RegisteredPluginTool>;
  private readonly cityName: string;

  constructor(ctx: Context, pluginTools: Map<string, RegisteredPluginTool>, cityName: string) {
    super(ctx, "tools");
    this.pluginTools = pluginTools;
    this.cityName = cityName;
  }

  private gate(
    spec: AgentToolRegistration,
    readOnly: boolean,
    input: Record<string, unknown>,
    wireCtx: DemosWireContext,
    run: () => Promise<unknown>,
  ): Promise<unknown> | unknown {
    if (spec.personal && wireCtx.ownerId !== wireCtx.askerId) throw new Error("Use your own personal assistant for this command.");
    if (wireCtx.forOwner && spec.who && !isWho(this.ctx, this.cityName, wireCtx.askerId, spec.who)) {
      throw new Error(`Caller lacks required role (${spec.who}) for ${spec.name}.`);
    }
    if (wireCtx.hasLocalGrant || (readOnly && (wireCtx.forOwner || spec.publicRead === true))) return run();
    const plugin = spec.plugin?.trim() || "pol";
    return {
      requiresDeviceWork: {
        summary: `Approve running ${plugin}/${spec.name}`,
        payload: {
          kind: "pol_plugin_command",
          plugin,
          tool: spec.name,
          ownerDid: wireCtx.ownerId,
          askerDid: wireCtx.askerId,
          arguments: input,
        },
      },
    };
  }

  register(spec: AgentToolRegistration): () => void {
    return this.ctx.effect(() => {
      const cmd = spec.command;
      const given: unknown = cmd;
      if (cmd && isCommandSpec(given)) {
        const plugin = spec.plugin?.trim() || "pol";
        const runCommand = cmd.run.bind(cmd);
        const descriptor = commandDescriptorOf(cmd);
        const [schema] = commandToolsJsonSchema(plugin, { [spec.name]: descriptor });
        const readOnly = !(schema?.effect === "write" || schema?.confirm === true);
        this.pluginTools.set(spec.name, {
          name: spec.name,
          description: schema?.description ?? spec.description ?? descriptor.doc,
          parameters: (schema?.inputSchema ?? spec.parameters ?? { type: "object" }) as Record<string, unknown>,
          readOnly,
          execute: async (rawInput: Record<string, unknown>, wireCtx: DemosWireContext) => {
            const parsed = fromJson(rawInput);
            if (!isValueMap(parsed)) throw new Error("Command arguments must be an object.");
            const argProblem = valueProblem(descriptor.args, parsed);
            if (argProblem) throw new Error(argProblem);
            return this.gate(spec, readOnly, rawInput, wireCtx, async () => {
              const outcome = await runCommand(parsed, {
                app: plugin,
                city: this.cityName,
                asker: wireCtx.askerId,
                signal: AbortSignal.timeout(60_000),
                ...(spec.personal
                  ? {
                      personalJob: wireCtx.threadId,
                      ownsPersonalJob: (id: string) => id === wireCtx.threadId && wireCtx.ownerId === wireCtx.askerId,
                    }
                  : {}),
              });
              if (!outcome.ok) return { ...outcome.error, error: outcome.error.messageKey };
              const data = outcome.data ?? null;
              if (!isValue(data) || (descriptor.ret && valueProblem(descriptor.ret, data))) {
                throw new Error("Invalid plugin command output.");
              }
              return toJson(data);
            });
          },
        });
      } else if (typeof spec.execute === "function") {
        const execFn = spec.execute.bind(spec);
        this.pluginTools.set(spec.name, {
          name: spec.name,
          ...(spec.description !== undefined ? { description: spec.description } : {}),
          ...(spec.parameters !== undefined ? { parameters: spec.parameters } : {}),
          readOnly: true,
          execute: async (args, wireCtx) => this.gate(spec, true, args, wireCtx, () => execFn(args, { asker: wireCtx.askerId })),
        });
      }
      return () => {
        this.pluginTools.delete(spec.name);
      };
    }, `tools.register(${spec.name})`);
  }
}

export class AgentHostService extends Service {
  readonly work: CityWorkService;
  readonly cityRoster: CityRoster;
  readonly assigningEditor: CityAssigningEditor;

  constructor(ctx: Context, work: CityWorkService, cityRoster: CityRoster, assigningEditor: CityAssigningEditor) {
    super(ctx, "demos");
    this.work = work;
    this.cityRoster = cityRoster;
    this.assigningEditor = assigningEditor;
  }
}

declare module "cordis" {
  interface Context {
    demos: AgentHostService;
    tools: AgentToolsService;
  }
}

export const name = "demos";
export const inject = ["svc", "cities", "records", "quota"];

const ARCHIVE_MATERIAL_TYPES = ["tape/take", "arc/deck", "arc/item", "arc/file", "arc/article"] as const;
const RETIRED_SCOPE_RE = /^(?:demos|agent)\/publish-/i;
const GOVERNING_SCOPE_RE = /^(?:cap|city|site\/grant|site\/revoke)(?:\/|$)/i;
const FORBIDDEN_BOT_SCOPES = new Set([
  "agent/approve",
  "agent/pass-grant",
  "demos/approve",
  "demos/pass-grant",
  "demos/devices-submit",
  "demos/devices-revoke",
  "demos/bots-save",
  "demos/settings-save",
]);

function cityPassKey(botId: string): string {
  const clean = botId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-");
  if (!clean) throw new SvcFailure("bad", "Invalid bot identifier.");
  return `demos-bot-${clean}`;
}

function parseRef(ref: string): { readonly by: string; readonly key: string } | undefined {
  const sep = ref.indexOf("~");
  if (sep <= 0 || sep >= ref.length - 1) return undefined;
  return { by: ref.slice(0, sep), key: ref.slice(sep + 1) };
}

const PRIVATE_MEMORY_TOOLS = new Set(["remember", "recall_memory", "codemode"]);

function shouldStripPrivateToolSummary(tool: string, summary?: unknown, detail?: unknown): boolean {
  if (PRIVATE_MEMORY_TOOLS.has(tool)) return true;
  if (tool === "read") {
    if (typeof summary === "string" && summary.includes("tool-result://")) return true;
    if (typeof detail === "string" && detail.includes("tool-result://")) return true;
  }
  return false;
}

function isRequestConflictError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const candidate = err as { readonly code?: unknown; readonly word?: unknown };
  return candidate.code === "conflict" || candidate.word === "conflict";
}

function sanitizeWireBlocks(blocks: readonly DemosMessageBlock[], redactPrivateMemory: boolean): readonly DemosMessageBlock[] {
  if (!redactPrivateMemory) return blocks;
  let changed = false;
  const out = blocks.map((block): DemosMessageBlock => {
    if (block.kind !== "tool" || !shouldStripPrivateToolSummary(block.tool, block.summary, block.detail)) return block;
    if (block.summary === undefined && block.detail === undefined) return block;
    changed = true;
    const { summary: _removedSummary, detail: _removedDetail, ...rest } = block;
    return rest;
  });
  return changed ? out : blocks;
}

function toWireDemosMessage(m: DemosThreadMessage, redactPrivateMemory = false) {
  const blocks = sanitizeWireBlocks(normalizeDemosMessageBlocks(m.blocks), redactPrivateMemory);
  return {
    seq: m.seq,
    eventSeq: m.eventSeq,
    messageId: m.messageId,
    threadId: m.threadId,
    role: m.role,
    ...(m.authorId !== undefined ? { authorDid: m.authorId } : {}),
    ...(m.authorBotId !== undefined ? { authorBotId: m.authorBotId } : {}),
    ...(m.requestId !== undefined ? { requestId: m.requestId } : {}),
    createdAt: m.createdAt,
    blocksJson: JSON.stringify(blocks),
  };
}

function toWireThreadEvent(ev: DemosThreadEvent, redactPrivateMemory = false) {
  const type = ev.eventType === "thread.updated" ? "thread.state" : ev.eventType;
  let state: string | undefined;
  if (ev.eventType === "thread.updated") {
    try {
      const parsed = JSON.parse(ev.payloadJson) as { state?: unknown };
      if (typeof parsed.state === "string") state = parsed.state;
    } catch {}
  }
  return {
    eventSeq: ev.eventSeq,
    type,
    threadId: ev.threadId,
    ...(ev.messageSeq !== undefined ? { seq: ev.messageSeq } : {}),
    ...(ev.message !== undefined ? { message: toWireDemosMessage(ev.message, redactPrivateMemory) } : {}),
    ...(state !== undefined ? { state } : {}),
    at: ev.createdAt,
  };
}

function toWireDeviceWork(w: {
  readonly workId: string;
  readonly threadId: string;
  readonly botId: string;
  readonly connector: string;
  readonly action: string;
  readonly summary: string;
  readonly payloadJson: string;
  readonly status: DemosDeviceWorkStatus;
  readonly result?: { readonly ok: boolean; readonly text: string };
  readonly createdAt: number;
  readonly updatedAt: number;
}) {
  return {
    workId: w.workId,
    threadId: w.threadId,
    botId: w.botId,
    connector: w.connector,
    action: w.action,
    summary: w.summary,
    payloadJson: w.payloadJson,
    status: w.status,
    ...(w.status === "sign_failed" && w.result?.text ? { errorReason: w.result.text } : {}),
    createdAt: w.createdAt,
    updatedAt: w.updatedAt,
  };
}

function extractThreadError(messages: readonly DemosThreadMessage[]): { error?: string; errorKind?: string } {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m) continue;
    for (let j = m.blocks.length - 1; j >= 0; j--) {
      const b = m.blocks[j];
      if (b?.kind === "error") {
        return {
          error: b.summary,
          ...(b.errorKind !== undefined ? { errorKind: b.errorKind } : {}),
        };
      }
    }
  }
  return {};
}

export async function apply(ctx: Context, config: LiveFields<Config>): Promise<void> {
  const city = operatedCity(ctx, name);
  const storage = ctx.records.storage;
  const pluginTools = new Map<string, RegisteredPluginTool>();

  const demosDir = join(storage.root, "demos");
  const legacyUiState = join(storage.root, "agent", "ui-state.json");
  const targetUiState = join(demosDir, "ui-state.json");
  if (!existsSync(targetUiState) && existsSync(legacyUiState)) {
    mkdirSync(demosDir, { recursive: true });
    cpSync(legacyUiState, targetUiState);
  }

  const demosBlobs = ctx.records.madeBlobs("demos-blobs");
  let demosRef!: DemosServer;
  const polMcp = createPolMcpConnector({
    ctx,
    serviceName: name,
    pluginTools,
    blobsStore: demosBlobs,
    stageFile: ({ ownerId, botId, threadId, forOwner }, path, bytes) =>
      demosRef.engine.vmPool.writeWorkspaceFile({ ownerId, botId, ...(forOwner ? {} : { guestThreadId: threadId }) }, path, bytes),
    readFile: ({ ownerId, botId, threadId, forOwner }, path) =>
      demosRef.engine.vmPool.readWorkspaceFile({ ownerId, botId, ...(forOwner ? {} : { guestThreadId: threadId }) }, path),
  });

  const keyStore = ctx.records.cityKeys(city);
  if (!keyStore.read(name)) {
    const legacyKey = keyStore.read("agent");
    if (legacyKey) keyStore.write(name, legacyKey);
  }
  const cityKeys = new CityServiceHub({ root: storage.root, city, env: {} });
  const ownModelKey = () => keyStore.read(name) ?? keyStore.read("agent") ?? cityKeys.keyOf("deepseek");
  const hostEnvKey = () => readKey(config.keyEnv) ?? process.env.POL_DEMOS_KEY?.trim() ?? process.env.POL_AGENT_KEY?.trim();
  const exeToken = readKey(config.exeTokenEnv) ?? cityKeys.keyOf("exe");
  const meter = ctx.quota.meter(demosMeter(config));
  const lists = new BotLists(targetUiState);
  importLegacyHostAssets({ city, storageRoot: storage.root, demosDir, lists });
  const limits = lists.workLimits();

  const demos = await DemosServer.open({
    dataDir: demosDir,
    models: deepSeekModels({ baseUrl: config.base, key: () => ownModelKey() ?? hostEnvKey() }),
    meterModel: billedModels({
      limits,
      city,
      meter,
      ledger: ctx.quota.city.ai,
      microsPerMillionTokens: () => readLive(config.microsPerMillionTokens),
    }),
    ...(config.model ? { defaultModel: { provider: "deepseek", modelId: config.model } } : {}),
    exeToken: exeToken?.includes("PRIVATE KEY") ? "" : (exeToken ?? ""),
    exeBaseVm: config.exeBaseVm,
    mcpServers: [polMcp],
    localCommands: ctx.records.dev,
    actsFor: (askerId, ownerId) => ownerId === city && isWho(ctx, city, askerId, "coordinator"),
    onSigned: (work, signed) => deliverSignedRecord(ctx, work, signed),
  });
  demosRef = demos;

  const uploads = new StagedUploadManager({
    dir: join(demosDir, "uploads"),
    artifacts: demos.engine.artifactsAndQuestions,
  });

  const staleRows = demos.engine.db
    .prepare("SELECT work_id, payload_json FROM demos_device_works WHERE status = 'pending' AND action = 'service_call'")
    .all() as { work_id: string; payload_json: string }[];
  for (const row of staleRows) {
    try {
      const parsed = JSON.parse(row.payload_json) as { service?: unknown };
      if (typeof parsed.service === "string" && INTERNAL_UI_SERVICES.has(parsed.service)) {
        demos.engine.db
          .prepare("UPDATE demos_device_works SET status = 'declined', reported = 1, updated_at = ? WHERE work_id = ?")
          .run(Date.now(), row.work_id);
      }
    } catch {}
  }

  new AgentToolsService(ctx, pluginTools, city);

  const editor = assigningEditor(storage, () => cityView(ctx, city));
  const work = cityWork({ city, demos, ledger: ctx.quota.city.ai, checkAllowance: () => meter.check(city), limits });
  new AgentHostService(ctx, work, lists.cityRoster(city), editor);

  const checkWho = (did: string | undefined, who: Who): boolean => did !== undefined && isWho(ctx, city, did, who);
  const isMember = (did: string | undefined): boolean => checkWho(did, readLive(config.who)) || checkWho(did, "coordinator");
  const isCoord = (did: string | undefined): boolean => checkWho(did, "coordinator");
  const decidesFor = (asker: string, ownerId: string): boolean => ownerId === asker || (ownerId === city && isCoord(asker));
  const checkAllowance = (ownerId: string, askerId: string): void => meter.check(payerOf(city, { ownerId, askerId }));

  ctx.on("records/kept", (header, cid) => {
    if (header.body === null) return;
    if (header.to !== undefined && header.to !== city) return;
    const store = storage.existing(header.by);
    const body = store ? readBodyMap(storage, store, header) : undefined;
    const cidStr = cid.toString();
    void demos.routines
      .webhook({
        eventId: `rec:${cidStr}`,
        eventType: header.type,
        ...(isPrivateRecordType(header.type) ? { targetOwnerId: header.by } : {}),
        payload: {
          cid: cidStr,
          by: header.by,
          ...(header.to !== undefined ? { to: header.to } : {}),
          type: header.type,
          key: header.key,
          at: Number(header.at),
          ...(body !== undefined ? { body: toJsonValue(body) } : {}),
        },
      })
      .catch(() => undefined);
  });

  ctx.inject(["http"], (httpCtx) => {
    const httpHandler = createDemosHttpHandler(demos, (req) => memberOf(req, ctx.records, httpCtx.http.origins, isMember), {
      actsFor: (askerId, ownerId) => ownerId === city && isCoord(askerId),
      checkAllowance,
      uploadStream: (input) => uploads.uploadHttpStream(input),
    });
    httpCtx.http.mount({
      path: "pol-demos/",
      methods: ["GET", "POST"],
      handle: async (req) => {
        const res = await httpHandler(req);
        const headers = new Headers(res.headers);
        for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
        return new Response(res.body, { status: res.status, headers });
      },
    });
  });

  const requireCaller = (c: CallContext): string => {
    if (!c.asker || !isMember(c.asker)) throw new SvcFailure("deny", "Member sign-in required.");
    return c.asker;
  };
  const resolveReadOwner = (c: CallContext, requested?: string): string => {
    const asker = requireCaller(c);
    if (!requested || requested === asker) return asker;
    if (requested === city) return city;
    throw new SvcFailure("deny", "Cannot inspect another member's private bot.");
  };
  const resolveWriteOwner = (c: CallContext, requested?: string): string => {
    const asker = requireCaller(c);
    if (!requested || requested === asker) return asker;
    if (decidesFor(asker, requested)) return requested;
    throw new SvcFailure("deny", "Cannot modify another member's bot.");
  };
  const requireDecider = (c: CallContext, ownerId: string): string => {
    const asker = requireCaller(c);
    if (!decidesFor(asker, ownerId)) throw new SvcFailure("deny");
    return asker;
  };
  const threadOwner = (threadId: string): string => {
    const thread = demos.engine.collab.getThread(threadId);
    if (!thread) throw new SvcFailure("none", `Thread ${threadId} not found.`);
    return thread.ownerId;
  };
  const requireThreadReader = (c: CallContext, threadId: string): string => {
    const asker = requireCaller(c);
    const ownerId = threadOwner(threadId);
    if (ownerId !== asker && ownerId !== city && !demos.engine.collab.isInThread(threadId, asker)) {
      throw new SvcFailure("deny");
    }
    return ownerId;
  };
  const requireArtifactReader = (c: CallContext, artifactId: string): void => {
    const asker = requireCaller(c);
    const artifact = demos.engine.artifactsAndQuestions.getArtifact(artifactId);
    if (!artifact) throw new SvcFailure("none", `Artifact ${artifactId} not found.`);
    const { ownerId, threadId } = artifact;
    if (ownerId !== asker && ownerId !== city && !demos.engine.collab.isInThread(threadId, asker)) throw new SvcFailure("deny");
  };

  const shouldRedactPrivateMemory = (
    thread: Pick<DemosThreadSummary, "ownerId" | "botId" | "isGroup"> | undefined,
    asker: string,
    message?: Pick<DemosThreadMessage, "authorId" | "authorBotId">,
  ): boolean => {
    if (!thread) return true;
    const owner = message?.authorId || thread.ownerId;
    const botId = message?.authorBotId || thread.botId;
    const bot = demos.engine.collab.getBot(owner, botId);
    if (bot?.botOnly) return false;
    return thread.isGroup || !decidesFor(asker, owner);
  };

  const shouldRedactLivePrivateMemory = (
    thread: Pick<DemosThreadSummary, "threadId" | "ownerId" | "botId" | "isGroup"> | undefined,
    asker: string,
  ): boolean => {
    if (shouldRedactPrivateMemory(thread, asker)) return true;
    if (!thread?.isGroup) return false;
    return demos.engine.collab
      .listThreadMembers(thread.threadId)
      .some((m) => m.memberKind === "bot" && demos.engine.collab.getBot(m.ownerId, m.botId ?? "demos")?.botOnly !== true);
  };

  const sanitizeLiveTools = (
    tools: readonly { readonly callId: string; readonly name: string; readonly status: string; readonly detail?: string }[],
    redactPrivateMemory: boolean,
  ) =>
    tools.map((t) => {
      if (redactPrivateMemory && shouldStripPrivateToolSummary(t.name, undefined, t.detail) && t.detail !== undefined) {
        const { detail: _removedDetail, ...rest } = t;
        return rest;
      }
      return { ...t };
    });

  const compileDeliverablesForThread = (
    thread: Pick<DemosThreadSummary, "threadId" | "ownerId" | "botId" | "isGroup">,
  ): DemosCompiledDeliverable[] => {
    const artifacts = demos.artifacts.list({ ownerId: thread.ownerId, threadId: thread.threadId });
    if (artifacts.length === 0) return [];
    const allowedBotScopes = thread.isGroup
      ? new Set(
          demos.engine.collab
            .listThreadMembers(thread.threadId)
            .filter((m) => m.memberKind === "bot")
            .map((m) => `${m.ownerId}\0${m.botId ?? "demos"}`),
        )
      : undefined;
    const compiled = compileThreadDeliverables({
      artifacts,
      readBytes: (artifactId) => demos.engine.artifactsAndQuestions.readArtifactBytes(artifactId)?.bytes,
      readBoundImage: (artifact, relPath) => {
        if (artifact.threadId !== thread.threadId) return undefined;
        const primaryMatch = artifact.ownerId === thread.ownerId && artifact.botId === thread.botId;
        const groupBotMatch = allowedBotScopes?.has(`${artifact.ownerId}\0${artifact.botId}`) === true;
        if (!primaryMatch && !groupBotMatch) return undefined;
        return demos.engine.artifactsAndQuestions.readBoundImageBytes({
          artifactId: artifact.artifactId,
          ownerId: artifact.ownerId,
          botId: artifact.botId,
          threadId: thread.threadId,
          relPath,
        });
      },
      workspaceDir: demos.engine.vmPool.botWorkspaceDir(thread.ownerId, thread.botId),
      blobsStore: demosBlobs,
      hostBlobSize: (cid) =>
        statSync(join(storage.root, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString()), { throwIfNoEntry: false })?.size,
    });
    return compiled.deliverables;
  };

  const verifyRecapStorageVisibility = (eventRef: string, materialRefs: readonly string[]): boolean => {
    const nowInt = Math.trunc(storage.now());
    storage.releaseHeldBack(nowInt);
    const view = cityView(ctx, city);
    const office = new Set<string>([city, ...view.holders.coordinator, ...view.holders.curator]);

    const hiddenRefs = new Set<string>();
    for (const store of storage.holders({ type: "arc/hide" })) {
      if (!office.has(store.did)) continue;
      for (const p of store.paths()) {
        if (p.type !== "arc/hide") continue;
        const held = store.current("arc/hide", p.key);
        if (held && held.header.body !== null && (held.header.to === undefined || held.header.to === city)) {
          hiddenRefs.add(p.key);
        }
      }
    }
    for (const store of storage.holders({ type: "arc/mark" })) {
      if (!office.has(store.did)) continue;
      for (const p of store.paths()) {
        if (p.type !== "arc/mark") continue;
        const held = store.current("arc/mark", p.key);
        if (!held || held.header.body === null) continue;
        if (held.header.to !== undefined && held.header.to !== city) continue;
        const body = readBodyMap(storage, store, held.header);
        if (body && (body.hide === true || body.state === "hide" || body.kind === "hide")) {
          hiddenRefs.add(p.key);
        }
      }
    }

    const parsedEvent = parseRef(eventRef);
    if (!parsedEvent || hiddenRefs.has(eventRef)) return false;
    const evStore = storage.existing(parsedEvent.by);
    if (!evStore) return false;
    const evHeld = evStore.current("ev/event", parsedEvent.key);
    if (!evHeld || evHeld.header.body === null) return false;
    if (evHeld.header.to !== undefined && evHeld.header.to !== city) return false;
    const evBody = readBodyMap(storage, evStore, evHeld.header);
    if (!evBody) return false;
    if (evBody.private === true || evBody.scope === "private" || evBody.cancelled === true) return false;

    for (const store of storage.holders({ type: "ev/trash" })) {
      if (store.did !== parsedEvent.by && !office.has(store.did)) continue;
      const trashed = store.current("ev/trash", eventRef) ?? store.current("ev/trash", parsedEvent.key);
      if (trashed && trashed.header.body !== null && (trashed.header.to === undefined || trashed.header.to === city)) {
        const tb = readBodyMap(storage, store, trashed.header);
        if (tb?.on === true) return false;
      }
    }
    for (const store of storage.holders({ type: "ev/review" })) {
      if (!office.has(store.did)) continue;
      const rev = store.current("ev/review", eventRef);
      if (rev && rev.header.body !== null && (rev.header.to === undefined || rev.header.to === city)) {
        const rb = readBodyMap(storage, store, rev.header);
        if (rb?.ok === false) return false;
      }
    }

    if (materialRefs.length === 0) return false;
    for (const matRef of materialRefs) {
      if (hiddenRefs.has(matRef)) return false;
      const parsedMat = parseRef(matRef);
      if (!parsedMat) return false;
      const matStore = storage.existing(parsedMat.by);
      if (!matStore) return false;
      let foundVisible = false;
      for (const matType of ARCHIVE_MATERIAL_TYPES) {
        const held = matStore.current(matType, parsedMat.key);
        if (!held || held.header.body === null) continue;
        if (held.header.to !== undefined && held.header.to !== city) continue;
        const body = readBodyMap(storage, matStore, held.header);
        if (body && body.private !== true) {
          foundVisible = true;
          break;
        }
      }
      if (!foundVisible) return false;
    }

    return true;
  };

  const resolveThreadOrigin = (
    thread: DemosThreadSummary,
    precompiledDeliverables?: readonly DemosCompiledDeliverable[],
  ): DemosThreadOrigin | undefined => {
    if (!thread.originKind && !thread.originRoutineId && !thread.originTriggerJson) return undefined;
    const kind: DemosThreadOrigin["kind"] = thread.originKind === "routine" || thread.originKind === "event" ? thread.originKind : "chat";
    const triggerJson = thread.originTriggerJson;
    let verified = Boolean(thread.originSettled);

    if (triggerJson) {
      const source = recapSource(triggerJson);
      if (source) {
        if (!thread.originSettled || thread.state !== "idle") {
          verified = false;
        } else {
          const deliverables = precompiledDeliverables ?? compileDeliverablesForThread(thread);
          const articles = recapArticles(deliverables, source);
          const editorial = cityArticle(triggerJson);
          const auto = editorial ? undefined : automaticArticle(triggerJson);
          const requiredLang = editorial?.language ?? auto?.language;
          const deliverablesValid =
            Boolean(articles?.length) && (!requiredLang || (articles?.length === 1 && articles[0]?.lang === requiredLang));
          verified = deliverablesValid && verifyRecapStorageVisibility(source.event, source.from);
        }
      }
    }

    return {
      kind,
      ...(thread.originRoutineId !== undefined ? { routineId: thread.originRoutineId } : {}),
      ...(triggerJson !== undefined ? { triggerJson } : {}),
      verified,
    };
  };

  const toWireThreadSummary = (
    t: DemosThreadSummary,
    extra?: {
      readonly deliverables?: readonly DemosCompiledDeliverable[];
      readonly error?: string;
      readonly errorKind?: string;
    },
  ) => {
    const artifactCount = demos.engine.artifactsAndQuestions.countArtifacts(t.threadId);
    const origin = resolveThreadOrigin(t, extra?.deliverables);
    return {
      threadId: t.threadId,
      botId: t.botId,
      ownerDid: t.ownerId,
      title: t.title,
      state: t.state,
      tokens: t.tokens,
      artifactCount,
      ...(origin !== undefined ? { origin } : {}),
      ...(t.unread > 0 ? { unread: t.unread } : {}),
      ...(extra?.error !== undefined ? { error: extra.error } : {}),
      ...(extra?.errorKind !== undefined ? { errorKind: extra.errorKind } : {}),
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
    };
  };

  const listVerifiedCapGrants = (ownerId: string, filterBotId?: string): DemosDeviceGrantItem[] => {
    const nowMs = Math.trunc(storage.now());
    const store = storage.existing(ownerId);
    if (!store) return [];
    const bots = demos.bots.list({ ownerId });
    const botByDid = new Map<string, string>();
    for (const b of bots) botByDid.set(b.agentDid, b.botId);
    if (filterBotId) {
      const target = demos.bots.get({ ownerId, botId: filterBotId }).bot;
      botByDid.set(target.agentDid, target.botId);
    }

    const out: DemosDeviceGrantItem[] = [];
    for (const p of store.paths()) {
      if (p.type !== CAP_GRANT_TYPE) continue;
      const held = store.current(CAP_GRANT_TYPE, p.key);
      if (!held || held.header.body === null) continue;
      if (held.header.to !== undefined && held.header.to !== city) continue;
      const body = readBodyMap(storage, store, held.header);
      if (!body) continue;
      const parsed = parsePassGrant(body);
      if (typeof parsed === "string") continue;
      const botId =
        botByDid.get(parsed.who) ??
        (p.key.startsWith("demos-bot-")
          ? p.key.slice("demos-bot-".length)
          : p.key.startsWith("city-agent-")
            ? p.key.slice("city-agent-".length)
            : undefined);
      if (!botId) continue;
      if (filterBotId && botId.toLowerCase() !== filterBotId.toLowerCase()) continue;
      const checked = verifyStoredPass(storage, city, parsed.who, held.cid, nowMs);
      const at = Number(held.header.at);
      out.push({
        grantId: `cap:${ownerId}:${p.key}`,
        botId,
        ownerDid: ownerId,
        agentDid: parsed.who,
        source: "cap_grant",
        can: [...parsed.can],
        active: checked.ok,
        key: p.key,
        cap: held.cid.toString(),
        ...(parsed.end !== undefined ? { end: parsed.end } : {}),
        createdAt: at,
        updatedAt: at,
      });
    }
    return out;
  };

  const activeCityScopesFor = (ownerId: string, botId: string): string[] | undefined => {
    if (ownerId !== city) return undefined;
    const grants = listVerifiedCapGrants(city, botId).filter((g) => g.active);
    if (grants.length === 0) return [];
    const scopes = new Set<string>();
    for (const g of grants) {
      for (const s of g.can) scopes.add(s);
    }
    return [...scopes];
  };

  const toWireBotSummary = async (ownerId: string, b: ReturnType<DemosServer["bots"]["list"]>[number]) => {
    const home = demos.engine.collab.findHomeThread(ownerId, b.botId);
    const homeState = home ? await demos.engine.computeThreadState(home.threadId) : undefined;
    const grantedScopes = activeCityScopesFor(ownerId, b.botId);
    return {
      botId: b.botId,
      ownerDid: b.ownerId,
      agentDid: b.agentDid,
      displayName: b.displayName,
      botOnly: b.botOnly,
      memoryCount: b.memoryCount,
      routineCount: b.routineCount,
      skillCount: b.skillCount,
      ...(home ? { homeThreadId: home.threadId } : {}),
      ...(homeState ? { homeState } : {}),
      ...(home && home.unread > 0 ? { unread: home.unread } : {}),
      ...(grantedScopes !== undefined ? { grantedScopes } : {}),
      updatedAt: b.updatedAt,
    };
  };

  const validateCityScopes = (agentDid: string, rawScopes: readonly string[]): string[] => {
    const unique: string[] = [];
    for (const raw of rawScopes) {
      const scope = raw.trim();
      if (!scope) continue;
      if (RETIRED_SCOPE_RE.test(scope)) {
        throw new SvcFailure("bad", `Scope "${scope}" is retired; use "arc/*" or "notice/post" instead.`);
      }
      if (GOVERNING_SCOPE_RE.test(scope)) {
        throw new SvcFailure("bad", `Governing scope "${scope}" cannot be granted to a bot.`);
      }
      if (FORBIDDEN_BOT_SCOPES.has(scope)) {
        throw new SvcFailure("bad", `Scope "${scope}" requires a human decision and cannot be granted to a bot.`);
      }
      if (!unique.includes(scope)) unique.push(scope);
    }
    if (unique.length > 0) {
      const parsed = parsePassGrant({ who: agentDid, can: unique });
      if (typeof parsed === "string") {
        throw new SvcFailure("bad", `Invalid grantedScopes: ${parsed}`);
      }
    }
    return unique;
  };

  const getThreadOrNone = async (opts: { threadId: string; limit?: number; beforeSeq?: number; afterSeq?: number }) => {
    try {
      return await demos.threads.get(opts);
    } catch (err) {
      if (err instanceof Error && /not found/i.test(err.message)) {
        throw new SvcFailure("none", err.message);
      }
      throw err;
    }
  };

  const buildThreadGetPayload = async (
    args: {
      readonly threadId: string;
      readonly limit?: number | bigint;
      readonly beforeSeq?: number | bigint;
      readonly afterSeq?: number | bigint;
    },
    c: CallContext,
  ) => {
    const asker = requireCaller(c);
    requireThreadReader(c, args.threadId);
    const limit = args.limit !== undefined ? Math.max(0, Math.min(500, Number(args.limit))) : undefined;
    const beforeSeq = args.beforeSeq !== undefined ? Number(args.beforeSeq) : undefined;
    const afterSeq = args.afterSeq !== undefined ? Number(args.afterSeq) : undefined;
    const view = await getThreadOrNone({
      threadId: args.threadId,
      ...(limit !== undefined ? { limit } : {}),
      ...(beforeSeq !== undefined ? { beforeSeq } : {}),
      ...(afterSeq !== undefined ? { afterSeq } : {}),
    });
    const redactLivePrivateMemory = shouldRedactLivePrivateMemory(view.thread, asker);
    const deliverables = compileDeliverablesForThread(view.thread);
    const queuedRows = demos.engine.collab.listQueuedDispatches({ threadId: args.threadId });
    const runSnap =
      view.thread.state === "running" || view.thread.state === "waiting_input" || view.thread.state === "failed"
        ? await demos.engine.inspectThreadRun(args.threadId, 20)
        : undefined;
    const msgErr = extractThreadError(view.messages);
    const error =
      msgErr.error ??
      (view.thread.state === "failed"
        ? runSnap?.runFailure?.detail?.trim() ||
          (runSnap?.runFailure ? `Run ended without answer (${runSnap.runFailure.reason}).` : undefined)
        : undefined);
    const errorKind =
      msgErr.errorKind ?? (view.thread.state === "failed" && runSnap?.runFailure?.reason === "turn_limit" ? "no_progress" : undefined);
    const livePayload =
      view.thread.state === "running"
        ? runSnap?.live
          ? {
              phase: runSnap.live.phase,
              ...(runSnap.live.text !== undefined ? { text: runSnap.live.text } : {}),
              ...(runSnap.live.tools ? { tools: sanitizeLiveTools(runSnap.live.tools, redactLivePrivateMemory) } : {}),
              ...(runSnap.live.retryAt !== undefined ? { retryAt: runSnap.live.retryAt } : {}),
              ...(runSnap.live.compacting !== undefined ? { compacting: runSnap.live.compacting } : {}),
            }
          : { phase: "thinking" as const }
        : view.thread.state === "waiting_input" && runSnap?.live?.tools?.length
          ? { phase: "tool" as const, tools: sanitizeLiveTools(runSnap.live.tools, redactLivePrivateMemory) }
          : undefined;

    return {
      thread: toWireThreadSummary(view.thread, {
        deliverables,
        ...(error !== undefined ? { error } : {}),
        ...(errorKind !== undefined ? { errorKind } : {}),
      }),
      messages: view.messages.map((m) => toWireDemosMessage(m, shouldRedactPrivateMemory(view.thread, asker, m))),
      cursor: view.eventCursor,
      hasMoreBefore: view.hasMoreBefore,
      hasMoreAfter: view.hasMoreAfter,
      ...(view.beforeSeq !== undefined ? { beforeSeq: view.beforeSeq } : {}),
      ...(livePayload !== undefined ? { live: livePayload } : {}),
      queued: queuedRows.map((d) => ({
        dispatchId: d.dispatchId,
        requestId: d.requestId,
        triggerKind: d.triggerKind,
        askerDid: d.askerId,
        ...(d.payload.whenBusy !== undefined ? { mode: d.payload.whenBusy } : {}),
        ...(d.payload.text !== undefined ? { text: d.payload.text } : {}),
        createdAt: d.createdAt,
      })),
      ...(deliverables.length > 0 ? { deliverables } : {}),
    };
  };

  const buildThreadSubscribePayload = async (
    args: {
      readonly threadId: string;
      readonly afterSeq?: number | bigint;
      readonly afterEventSeq?: number | bigint;
      readonly limit?: number | bigint;
    },
    c: CallContext,
  ) => {
    const asker = requireCaller(c);
    requireThreadReader(c, args.threadId);
    const sub = await demos.threads.subscribe({
      threadId: args.threadId,
      ...(args.afterSeq !== undefined ? { afterSeq: Number(args.afterSeq) } : {}),
      ...(args.afterEventSeq !== undefined ? { afterEventSeq: Number(args.afterEventSeq) } : {}),
      ...(args.limit !== undefined ? { limit: Number(args.limit) } : {}),
    });
    const baseThread = demos.engine.collab.getThread(args.threadId);
    const redactLivePrivateMemory = shouldRedactLivePrivateMemory(baseThread, asker);
    const runSnap =
      sub.state === "running" || sub.state === "waiting_input" || sub.state === "failed"
        ? await demos.engine.inspectThreadRun(args.threadId, 20)
        : undefined;
    const livePayload =
      sub.state === "running"
        ? runSnap?.live
          ? {
              phase: runSnap.live.phase,
              ...(runSnap.live.text !== undefined ? { text: runSnap.live.text } : {}),
              ...(runSnap.live.tools ? { tools: sanitizeLiveTools(runSnap.live.tools, redactLivePrivateMemory) } : {}),
              ...(runSnap.live.retryAt !== undefined ? { retryAt: runSnap.live.retryAt } : {}),
              ...(runSnap.live.compacting !== undefined ? { compacting: runSnap.live.compacting } : {}),
            }
          : { phase: "thinking" as const }
        : undefined;
    const msgErr = extractThreadError(sub.messages);
    return {
      threadId: sub.threadId,
      state: sub.state,
      cursor: sub.cursor,
      messages: sub.messages.map((m) => toWireDemosMessage(m, shouldRedactPrivateMemory(baseThread, asker, m))),
      events: sub.events.map((ev) => toWireThreadEvent(ev, shouldRedactPrivateMemory(baseThread, asker, ev.message))),
      ...(livePayload !== undefined ? { live: livePayload } : {}),
      ...(baseThread
        ? {
            thread: toWireThreadSummary(
              { ...baseThread, state: sub.state },
              {
                ...(msgErr.error !== undefined ? { error: msgErr.error } : {}),
                ...(msgErr.errorKind !== undefined ? { errorKind: msgErr.errorKind } : {}),
              },
            ),
          }
        : {}),
    };
  };

  const resolveInlineAttachments = async (
    raw: readonly {
      readonly name: string;
      readonly mime: string;
      readonly text?: string;
      readonly base64?: string;
      readonly cid?: string;
    }[],
  ): Promise<DemosInlineAttachment[]> => {
    const resolved: DemosInlineAttachment[] = [];
    for (const att of raw) {
      if (att.text !== undefined) {
        if (Buffer.byteLength(att.text, "utf8") > AGENT_ATTACHMENT_INLINE_MAX_BYTES) {
          throw new SvcFailure("big", `Inline attachment ${att.name} exceeds ${AGENT_ATTACHMENT_INLINE_MAX_BYTES} bytes.`);
        }
        resolved.push({ name: att.name, mime: att.mime, text: att.text });
      } else if (att.base64 !== undefined) {
        const bytes = Buffer.from(att.base64, "base64");
        if (bytes.byteLength > AGENT_ATTACHMENT_INLINE_MAX_BYTES) {
          throw new SvcFailure("big", `Inline attachment ${att.name} exceeds ${AGENT_ATTACHMENT_INLINE_MAX_BYTES} bytes.`);
        }
        resolved.push({ name: att.name, mime: att.mime, base64: att.base64 });
      } else if (att.cid !== undefined) {
        let parsedCid: Cid;
        try {
          parsedCid = Cid.parse(att.cid);
        } catch {
          throw new SvcFailure("bad", `Invalid attachment CID: ${att.cid}`);
        }
        const opened = await ctx.records.openBlob(parsedCid);
        if (!opened) throw new SvcFailure("none", `Attachment blob ${att.cid} not found on host.`);
        try {
          if (opened.size > AGENT_ATTACHMENT_INLINE_MAX_BYTES) {
            throw new SvcFailure("big", `Inline attachment ${att.name} exceeds ${AGENT_ATTACHMENT_INLINE_MAX_BYTES} bytes.`);
          }
          const buf = Buffer.alloc(opened.size);
          let read = 0;
          while (read < opened.size) {
            const r = await opened.file.read(buf, read, opened.size - read, read);
            if (r.bytesRead === 0) break;
            read += r.bytesRead;
          }
          resolved.push({ name: att.name, mime: att.mime, base64: buf.subarray(0, read).toString("base64") });
        } finally {
          await opened.file.close();
        }
      } else {
        throw new SvcFailure("bad", `Inline attachment ${att.name} must provide text, base64, or cid.`);
      }
    }
    return resolved;
  };

  const hostKey =
    hostEnvKey() ||
    process.env.ANTHROPIC_API_KEY ||
    process.env.OPENAI_API_KEY ||
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.OPENROUTER_API_KEY ||
    process.env.XAI_API_KEY;
  const keys = new KeyState(hostKey, () => storage.now());
  keys.setOwn(ownModelKey());
  if (keys.key) keys.worked();
  ctx.on("svc/key", () => keys.setOwn(ownModelKey()));
  const modelKeyCalls = keyCalls({
    service: name,
    keys,
    store: keyStore,
    provider: demos.engine.activeModelInfo().model.provider,
    model: () => demos.engine.activeModelInfo().model.modelId,
    is: checkWho,
  });

  const attachmentSettings = () => ({
    shortTexts: true,
    maxAttachmentBytes: AGENT_ATTACHMENT_MAX_BYTES,
    maxAttachmentChunkBytes: AGENT_ATTACHMENT_CHUNK_BYTES,
    maxAttachmentHttpStreamBytes: AGENT_ATTACHMENT_HTTP_STREAM_MAX_BYTES,
    maxAttachmentInlineBytes: AGENT_ATTACHMENT_INLINE_MAX_BYTES,
    maxAttachments: AGENT_ATTACHMENT_MAX_COUNT,
  });

  const demosProvider = provider(
    demosDescription,
    {
      async "threads-list"(args, c) {
        const ownerId = resolveReadOwner(c, args.owner);
        const list = await demos.threads.list({
          ownerId,
          ...(args.bot !== undefined ? { botId: args.bot } : {}),
          ...(args.limit !== undefined ? { limit: Number(args.limit) } : {}),
        });
        return {
          threads: list.map((t) => toWireThreadSummary(t)),
        };
      },
      async "threads-create"(args, c) {
        const ownerId = resolveWriteOwner(c, args.owner);
        const members = args.members?.map((m) => ({
          memberKind: m.memberKind === "bot" ? ("bot" as const) : ("user" as const),
          ownerId: m.ownerDid,
          ...(m.botId !== undefined ? { botId: m.botId } : {}),
          ...(m.displayName !== undefined ? { displayName: m.displayName } : {}),
        }));
        const created = demos.threads.create({
          ownerId,
          ...(args.bot !== undefined ? { botId: args.bot } : {}),
          ...(args.title !== undefined ? { title: args.title } : {}),
          ...(args.isHome !== undefined ? { isHome: args.isHome } : {}),
          ...(members !== undefined ? { members } : {}),
        });
        return { thread: toWireThreadSummary(created) };
      },
      async "threads-get"(args, c) {
        return buildThreadGetPayload(args, c);
      },
      async "threads-send"(args, c) {
        const asker = requireCaller(c);
        let ownerId: string;
        if (args.threadId) {
          const existing = demos.engine.collab.getThread(args.threadId);
          if (existing) {
            if (!decidesFor(asker, existing.ownerId) && !demos.engine.collab.isInThread(args.threadId, asker)) {
              throw new SvcFailure("deny");
            }
            ownerId = existing.ownerId;
          } else {
            ownerId = resolveWriteOwner(c, args.owner);
          }
        } else {
          ownerId = resolveWriteOwner(c, args.owner);
        }

        checkAllowance(ownerId, asker);

        const artifactIds = args.artifactIds ? [...args.artifactIds] : [];
        const inlineRaw = args.inlineAttachments ? [...args.inlineAttachments] : [];
        if (artifactIds.length + inlineRaw.length > AGENT_ATTACHMENT_MAX_COUNT) {
          throw new SvcFailure("bad", `At most ${AGENT_ATTACHMENT_MAX_COUNT} attachments are allowed per message.`);
        }
        for (const artId of artifactIds) {
          requireArtifactReader(c, artId);
        }
        const inlineAttachments = inlineRaw.length > 0 ? await resolveInlineAttachments(inlineRaw) : undefined;
        const whenBusy = args.whenBusy === "steer" || args.whenBusy === "followUp" ? args.whenBusy : undefined;
        const explicitBot = args.bot?.trim() || undefined;

        let res: { threadId: string; state: DemosThreadState };
        try {
          res = await demos.threads.send({
            ownerId,
            askerId: asker,
            text: args.text,
            ...(explicitBot !== undefined ? { botId: explicitBot } : {}),
            ...(args.threadId !== undefined ? { threadId: args.threadId } : {}),
            ...(args.title !== undefined ? { title: args.title } : {}),
            ...(args.soul !== undefined ? { soul: args.soul } : {}),
            ...(args.requestId !== undefined ? { requestId: args.requestId } : {}),
            ...(artifactIds.length > 0 ? { artifactIds } : {}),
            ...(inlineAttachments !== undefined ? { inlineAttachments } : {}),
            ...(args.cardFeedback !== undefined ? { cardFeedback: args.cardFeedback } : {}),
            ...(whenBusy !== undefined ? { whenBusy } : {}),
          });
        } catch (err) {
          if (isRequestConflictError(err)) {
            throw new SvcFailure(
              "conflict",
              err instanceof Error ? err.message : "The requestId was already used with different arguments.",
            );
          }
          throw err;
        }
        const latest = demos.engine.collab.listMessages(res.threadId, undefined, 1);
        const lastMsg = latest.messages.at(-1);
        return {
          threadId: res.threadId,
          state: res.state,
          ...(lastMsg ? { seq: lastMsg.seq, eventSeq: lastMsg.eventSeq } : {}),
        };
      },
      async "threads-stop"(args, c) {
        requireDecider(c, threadOwner(args.threadId));
        return demos.threads.stop({ threadId: args.threadId });
      },
      async "threads-answer"(args, c) {
        requireDecider(c, threadOwner(args.threadId));
        if (args.skip === true) {
          return demos.threads.stop({ threadId: args.threadId });
        }
        try {
          return await demos.threads.answer({
            threadId: args.threadId,
            questionId: args.questionId,
            answer: args.answer,
          });
        } catch (err) {
          throw new SvcFailure("bad", err instanceof Error ? err.message : String(err));
        }
      },
      async "threads-members"(args, c) {
        const asker = requireCaller(c);
        const ownerId = requireThreadReader(c, args.threadId);
        const add = args.add?.map((m) => {
          if (m.memberKind === "bot") {
            const botOwner = resolveWriteOwner(c, m.ownerDid);
            return {
              memberKind: "bot" as const,
              ownerId: botOwner,
              botId: m.botId?.trim() || "demos",
              ...(m.displayName !== undefined ? { displayName: m.displayName } : {}),
            };
          }
          if (!decidesFor(asker, ownerId)) throw new SvcFailure("deny", "Only the thread owner can add people.");
          return {
            memberKind: "user" as const,
            ownerId: m.ownerDid,
            ...(m.displayName !== undefined ? { displayName: m.displayName } : {}),
          };
        });
        const members = demos.threads.members({ threadId: args.threadId, ...(add !== undefined ? { add } : {}) });
        return {
          members: members.map((m) => ({
            threadId: m.threadId,
            memberKind: m.memberKind,
            ownerDid: m.ownerId,
            ...(m.botId !== undefined ? { botId: m.botId } : {}),
            displayName: m.displayName,
            joinedAt: m.joinedAt,
          })),
        };
      },
      async "threads-subscribe"(args, c) {
        return buildThreadSubscribePayload(args, c);
      },

      async "bots-list"(args, c) {
        const ownerId = resolveReadOwner(c, args.owner);
        const bots = await Promise.all(demos.bots.list({ ownerId }).map((b) => toWireBotSummary(ownerId, b)));
        return { bots };
      },
      async "bots-get"(args, c) {
        const ownerId = resolveReadOwner(c, args.owner);
        const d = demos.bots.get({ ownerId, botId: args.bot });
        if (args.markRead === true) {
          const home = demos.engine.collab.findHomeThread(ownerId, args.bot);
          if (home) demos.engine.collab.updateThreadMeta(home.threadId, { clearUnread: true });
        }
        const bot = await toWireBotSummary(ownerId, d.bot);
        const grantedScopes = activeCityScopesFor(ownerId, args.bot);
        return {
          bot,
          soul: d.soul,
          memoriesJson: JSON.stringify(d.memories),
          skillsJson: JSON.stringify(d.skills),
          ...(grantedScopes !== undefined ? { grantedScopes } : {}),
        };
      },
      async "bots-save"(args, c) {
        const asker = requireCaller(c);
        const ownerId = resolveWriteOwner(c, args.owner);
        let updated = demos.bots.save({
          ownerId,
          actorId: asker,
          botId: args.bot,
          ...(args.displayName !== undefined ? { displayName: args.displayName } : {}),
          ...(args.soul !== undefined ? { soul: args.soul } : {}),
          ...(args.memoryOpsJson !== undefined ? { memoryOpsJson: args.memoryOpsJson } : {}),
          ...(args.skillChangeJson !== undefined ? { skillChangeJson: args.skillChangeJson } : {}),
        });
        if (args.promoteToOwner?.trim()) {
          const targetOwner = resolveWriteOwner(c, args.promoteToOwner.trim());
          updated = demos.bots.promote({
            sourceOwnerId: ownerId,
            sourceBotId: args.bot,
            targetOwnerId: targetOwner,
            targetBotId: args.promoteAsBot?.trim() || args.bot,
          });
        }

        let grantItem: DemosDeviceGrantItem | undefined;
        let resolvedScopes: string[] | undefined;
        if (args.grantedScopes !== undefined) {
          if (ownerId !== city || !isCoord(asker)) {
            throw new SvcFailure("bad", "Only coordinators can issue city cap/grant passes for city bots.");
          }
          const cleanScopes = validateCityScopes(updated.agentDid, args.grantedScopes);
          const key = cityPassKey(updated.botId);
          if (cleanScopes.length === 0) {
            const existing = storage.existing(city)?.current(CAP_GRANT_TYPE, key);
            if (existing && existing.header.body !== null) {
              const revoked = await ctx.cities.remove(CAP_GRANT_TYPE, key);
              if (revoked.stat !== "ok") throw new SvcFailure("bad", `City pass revocation failed: ${revoked.stat}`);
            }
            resolvedScopes = [];
          } else {
            const nowMs = Math.trunc(storage.now());
            const end =
              args.grantEnd !== undefined
                ? Number(args.grantEnd)
                : args.grantTtlSeconds !== undefined
                  ? nowMs + Number(args.grantTtlSeconds) * 1000
                  : undefined;
            if (end !== undefined && (!Number.isSafeInteger(end) || end <= nowMs)) {
              throw new SvcFailure("bad", "grantEnd / grantTtlSeconds must be in the future.");
            }
            const body = {
              who: updated.agentDid,
              can: cleanScopes,
              ...(end !== undefined ? { end } : {}),
            };
            const kept = await ctx.cities.putRecord(CAP_GRANT_TYPE, key, body);
            if (kept.stat !== "ok" || !kept.cid) {
              throw new SvcFailure("bad", `City pass issuance failed: ${kept.stat}`);
            }
            resolvedScopes = cleanScopes;
            const at = Math.trunc(storage.now());
            grantItem = {
              grantId: `cap:${city}:${key}`,
              botId: updated.botId,
              ownerDid: city,
              agentDid: updated.agentDid,
              source: "cap_grant",
              can: cleanScopes,
              active: true,
              key,
              cap: kept.cid.toString(),
              ...(end !== undefined ? { end } : {}),
              createdAt: at,
              updatedAt: at,
            };
          }
        }

        const bot = await toWireBotSummary(updated.ownerId, updated);
        return {
          bot,
          ...(resolvedScopes !== undefined ? { grantedScopes: resolvedScopes } : {}),
          ...(grantItem !== undefined ? { grant: grantItem } : {}),
        };
      },
      async "bots-remove"(args, c) {
        const ownerId = resolveWriteOwner(c, args.owner);
        const removed = demos.bots.remove({ ownerId, botId: args.bot });
        if (removed.removed && ownerId === city) {
          const key = cityPassKey(args.bot);
          const existing = storage.existing(city)?.current(CAP_GRANT_TYPE, key);
          if (existing && existing.header.body !== null) {
            await ctx.cities.remove(CAP_GRANT_TYPE, key).catch(() => undefined);
          }
        }
        return removed;
      },
      async "bots-promote"(args, c) {
        const asker = requireCaller(c);
        if (args.sourceOwner !== asker && !(args.sourceOwner === city && isCoord(asker))) {
          throw new SvcFailure("deny");
        }
        const targetOwner = resolveWriteOwner(c, args.targetOwner?.trim() || city);
        const promoted = demos.bots.promote({
          sourceOwnerId: args.sourceOwner,
          sourceBotId: args.sourceBot,
          targetOwnerId: targetOwner,
          targetBotId: args.targetBot,
          ...(args.name !== undefined ? { displayName: args.name } : {}),
          ...(args.copyRoutines !== undefined ? { copyRoutines: args.copyRoutines } : {}),
        });
        return { bot: await toWireBotSummary(promoted.ownerId, promoted) };
      },

      async "skills-list"(args, c) {
        const ownerId = resolveReadOwner(c, args.owner);
        const skills = demos.skills.list({ ownerId, botId: args.bot });
        return {
          skills: skills.map((s) => ({
            slug: s.slug,
            revision: s.revision,
            name: s.name,
            summary: s.summary,
            steps: [...s.steps],
            markdown: s.markdown,
            learned: false,
            canRestore: s.canRestore,
          })),
        };
      },
      async "skills-save"(args, c) {
        const ownerId = resolveWriteOwner(c, args.owner);
        const slug =
          args.slug.trim() ||
          (args.name?.trim()
            ? args.name
                .trim()
                .toLowerCase()
                .replace(/[^a-z0-9_-]+/g, "-")
                .replace(/^-+|-+$/g, "")
                .slice(0, 64) || randomUUID().slice(0, 8)
            : randomUUID().slice(0, 8));
        try {
          const skills = demos.skills.save({
            ownerId,
            botId: args.bot,
            slug,
            ...(args.name !== undefined ? { name: args.name } : {}),
            ...(args.summary !== undefined ? { summary: args.summary } : {}),
            ...(args.steps !== undefined ? { steps: args.steps } : {}),
            ...(args.markdown !== undefined ? { markdown: args.markdown } : {}),
            ...(args.restore !== undefined ? { restore: args.restore } : {}),
          });
          return {
            skills: skills.map((s) => ({
              slug: s.slug,
              revision: s.revision,
              name: s.name,
              summary: s.summary,
              steps: [...s.steps],
              markdown: s.markdown,
              learned: false,
              canRestore: s.canRestore,
            })),
          };
        } catch (err) {
          throw new SvcFailure("bad", err instanceof Error ? err.message : String(err));
        }
      },
      async "skills-remove"(args, c) {
        const ownerId = resolveWriteOwner(c, args.owner);
        const skills = demos.skills.remove({ ownerId, botId: args.bot, slug: args.slug });
        return {
          skills: skills.map((s) => ({
            slug: s.slug,
            revision: s.revision,
            name: s.name,
            summary: s.summary,
            steps: [...s.steps],
            markdown: s.markdown,
            learned: false,
            canRestore: s.canRestore,
          })),
        };
      },

      async "memory-list"(args, c) {
        const ownerId = resolveReadOwner(c, args.owner);
        const memories = demos.memory.list({ ownerId, botId: args.bot });
        return {
          memories: memories.map((m) => ({
            id: m.id,
            bot: args.bot,
            scope: m.scope,
            topic: m.topic,
            text: m.text,
            updatedAt: m.updatedAt,
          })),
        };
      },
      async "memory-save"(args, c) {
        const asker = requireCaller(c);
        const ownerId = resolveWriteOwner(c, args.owner);
        const topic = args.topic?.trim() || "General";
        const text = args.text.trim();
        if (!text) throw new SvcFailure("bad", "Memory text is required.");
        if (ownerId === city) {
          if (topic.length > CITY_NOTE_LIMITS.topic || text.length > CITY_NOTE_LIMITS.text) {
            throw new SvcFailure("bad", "City assistant note exceeds length limit.");
          }
        }
        const scope = args.scope === "user" || args.scope === "bot" ? args.scope : undefined;
        const formatted = topic && topic !== "General" ? `${topic}: ${text}` : text;
        const existingList = demos.memory.list({ ownerId, botId: args.bot });
        const existing = args.id ? existingList.find((m) => m.id === args.id) : undefined;
        if (args.id && !existing) {
          throw new SvcFailure("none", `Memory ${args.id} not found.`);
        }
        if (existing && args.expectedUpdatedAt !== undefined && Number(args.expectedUpdatedAt) !== existing.updatedAt) {
          throw new SvcFailure("conflict", "Memory entry changed. Refresh and try again.");
        }
        const res = demos.memory.apply({
          ownerId,
          botId: args.bot,
          actorId: asker,
          operations: existing
            ? [
                {
                  action: "replace",
                  scope: existing.scope,
                  oldText: existing.text,
                  text: formatted,
                  ...(args.until !== undefined ? { until: args.until } : {}),
                },
              ]
            : [
                {
                  action: "add",
                  ...(scope !== undefined ? { scope } : {}),
                  text: formatted,
                  ...(args.until !== undefined ? { until: args.until } : {}),
                },
              ],
        });
        if (!res.ok) throw new SvcFailure("bad", res.error);
        const refreshed = demos.memory.list({ ownerId, botId: args.bot });
        const saved = refreshed.find((m) => m.text.includes(formatted)) ?? refreshed.at(-1);
        return {
          memory: {
            id: saved?.id ?? randomUUID().slice(0, 8),
            bot: args.bot,
            scope: saved?.scope ?? scope ?? "bot",
            topic: saved?.topic ?? topic,
            text: saved?.text ?? formatted,
            updatedAt: saved?.updatedAt ?? Date.now(),
          },
        };
      },
      async "memory-remove"(args, c) {
        const asker = requireCaller(c);
        const ownerId = resolveWriteOwner(c, args.owner);
        const target = demos.memory.list({ ownerId, botId: args.bot }).find((m) => m.id === args.id);
        if (!target) return { removed: false };
        if (args.expectedUpdatedAt !== undefined && Number(args.expectedUpdatedAt) !== target.updatedAt) {
          throw new SvcFailure("conflict", "Memory entry changed. Refresh and try again.");
        }
        const res = demos.memory.apply({
          ownerId,
          botId: args.bot,
          actorId: asker,
          operations: [{ action: "remove", scope: target.scope, oldText: target.text }],
        });
        if (!res.ok) throw new SvcFailure("bad", res.error);
        return { removed: true };
      },

      async "artifacts-list"(args, c) {
        const ownerId = args.threadId !== undefined ? requireThreadReader(c, args.threadId) : resolveReadOwner(c, args.owner);
        const items = demos.artifacts.list({
          ownerId,
          ...(args.threadId !== undefined ? { threadId: args.threadId } : {}),
          ...(args.bot !== undefined ? { botId: args.bot } : {}),
        });
        return {
          artifacts: items.map((a) => ({
            artifactId: a.artifactId,
            threadId: a.threadId,
            botId: a.botId,
            name: a.name,
            version: a.version,
            artifactKind: a.artifactKind,
            mime: a.mime,
            description: a.description,
            sizeBytes: a.sizeBytes,
            createdAt: a.createdAt,
          })),
        };
      },
      async "artifacts-get"(args, c) {
        requireArtifactReader(c, args.artifactId);
        const res = demos.artifacts.get({
          artifactId: args.artifactId,
          ...(args.includeContent !== undefined ? { includeContent: args.includeContent } : {}),
        });
        return {
          artifact: {
            artifactId: res.artifact.artifactId,
            threadId: res.artifact.threadId,
            botId: res.artifact.botId,
            name: res.artifact.name,
            version: res.artifact.version,
            artifactKind: res.artifact.artifactKind,
            mime: res.artifact.mime,
            description: res.artifact.description,
            sizeBytes: res.artifact.sizeBytes,
            createdAt: res.artifact.createdAt,
          },
          ...(res.contentBase64 !== undefined ? { contentBase64: res.contentBase64 } : {}),
          ...(res.textPreview !== undefined ? { textPreview: res.textPreview } : {}),
        };
      },
      async "artifacts-content"(args, c) {
        requireArtifactReader(c, args.artifactId);
        return demos.artifacts.content({ artifactId: args.artifactId });
      },
      async "artifacts-upload"(args, c) {
        const ownerId = resolveWriteOwner(c, args.owner);
        const requestedThreadId = args.threadId?.trim() || undefined;
        if (requestedThreadId) requireThreadReader(c, requestedThreadId);
        const existingThread = requestedThreadId ? demos.engine.collab.getThread(requestedThreadId) : undefined;
        const botId = args.bot?.trim() || existingThread?.botId || "demos";
        const threadId = requestedThreadId || demos.threads.create({ ownerId, botId, isHome: true }).threadId;
        const res = await uploads.uploadChunk({
          ownerId,
          botId,
          threadId,
          name: args.name,
          mime: args.mime,
          bytes: args.bytes,
          ...(args.clientNonce !== undefined ? { clientNonce: args.clientNonce } : {}),
          ...(args.uploadId !== undefined ? { uploadId: args.uploadId } : {}),
          ...(args.offset !== undefined ? { offset: Number(args.offset) } : {}),
          ...(args.totalSize !== undefined ? { totalSize: Number(args.totalSize) } : {}),
          ...(args.done !== undefined ? { done: args.done } : {}),
        });
        return {
          uploadId: res.uploadId,
          ...(res.artifactId !== undefined ? { artifactId: res.artifactId } : {}),
          size: res.size,
          mime: res.mime,
          offset: res.offset,
          complete: res.complete,
          ...(res.artifact
            ? {
                artifact: {
                  artifactId: res.artifact.artifactId,
                  threadId: res.artifact.threadId,
                  botId: res.artifact.botId,
                  name: res.artifact.name,
                  version: res.artifact.version,
                  artifactKind: res.artifact.artifactKind,
                  mime: res.artifact.mime,
                  description: res.artifact.description,
                  sizeBytes: res.artifact.sizeBytes,
                  createdAt: res.artifact.createdAt,
                },
              }
            : {}),
        };
      },

      async "routines-list"(args, c) {
        const ownerId = resolveReadOwner(c, args.owner);
        return {
          routines: demos.routines.list({ ownerId, ...(args.bot !== undefined ? { botId: args.bot } : {}) }).map((r) => ({
            id: r.id,
            ownerDid: r.ownerId,
            botId: r.botId,
            name: r.name,
            prompt: r.prompt,
            enabled: r.enabled,
            ...(r.schedule !== undefined ? { schedule: r.schedule } : {}),
            timezone: r.timezone,
            ...(r.eventType !== undefined ? { eventType: r.eventType } : {}),
            ...(r.lastRunAt !== undefined ? { lastRunAt: r.lastRunAt } : {}),
            ...(r.lastThreadId !== undefined ? { lastThreadId: r.lastThreadId } : {}),
            createdAt: r.createdAt,
            updatedAt: r.updatedAt,
          })),
        };
      },
      async "routines-save"(args, c) {
        const ownerId = resolveWriteOwner(c, args.owner);
        try {
          const r = demos.routines.save({
            ...(args.id !== undefined ? { id: args.id } : {}),
            ownerId,
            botId: args.bot,
            name: args.name,
            prompt: args.prompt,
            ...(args.enabled !== undefined ? { enabled: args.enabled } : {}),
            ...(args.schedule !== undefined ? { schedule: args.schedule } : {}),
            ...(args.timezone !== undefined ? { timezone: args.timezone } : {}),
            ...(args.eventType !== undefined ? { eventType: args.eventType } : {}),
          });
          return {
            routine: {
              id: r.id,
              ownerDid: r.ownerId,
              botId: r.botId,
              name: r.name,
              prompt: r.prompt,
              enabled: r.enabled,
              ...(r.schedule !== undefined ? { schedule: r.schedule } : {}),
              timezone: r.timezone,
              ...(r.eventType !== undefined ? { eventType: r.eventType } : {}),
              ...(r.lastRunAt !== undefined ? { lastRunAt: r.lastRunAt } : {}),
              ...(r.lastThreadId !== undefined ? { lastThreadId: r.lastThreadId } : {}),
              createdAt: r.createdAt,
              updatedAt: r.updatedAt,
            },
          };
        } catch (err) {
          throw new SvcFailure("bad", err instanceof Error ? err.message : String(err));
        }
      },
      async "routines-remove"(args, c) {
        const ownerId = resolveWriteOwner(c, args.owner);
        return demos.routines.remove({ ownerId, id: args.id });
      },
      async "routines-run"(args, c) {
        const asker = requireCaller(c);
        const ownerId = resolveWriteOwner(c, args.owner);
        checkAllowance(ownerId, asker);
        const res = await demos.routines.run({ ownerId, id: args.id });
        return {
          ...(res.threadId !== undefined ? { threadId: res.threadId } : {}),
          state: res.state,
          ...(res.skipped !== undefined ? { skipped: res.skipped } : {}),
          ...(res.reason !== undefined ? { reason: res.reason } : {}),
        };
      },

      async "devices-pending"(args, c) {
        const ownerId = resolveReadOwner(c, args.owner);
        return {
          items: demos.devices
            .pending({ ownerId, ...(args.threadId !== undefined ? { threadId: args.threadId } : {}) })
            .map(toWireDeviceWork),
        };
      },
      async "devices-submit"(args, c) {
        const work = demos.engine.toolGate.getDeviceWork(args.workId);
        if (!work) throw new SvcFailure("none", "This request is not in this thread.");
        const actorId = requireDecider(c, work.ownerId);
        const outcome =
          args.outcome === "approved" || args.outcome === "declined" || args.outcome === "sign_failed"
            ? args.outcome
            : args.approve !== undefined
              ? args.approve
                ? ("approved" as const)
                : ("declined" as const)
              : undefined;
        if (outcome === undefined) {
          throw new SvcFailure("bad", "Provide approve or outcome (approved, declined, or sign_failed).");
        }
        try {
          const item = await demos.devices.submit({
            workId: args.workId,
            outcome,
            actorId,
            ...(args.signedPayloadJson !== undefined ? { signedPayloadJson: args.signedPayloadJson } : {}),
            ...(args.errorReason !== undefined ? { errorReason: args.errorReason } : {}),
            ...(args.grantScope !== undefined ? { grantScope: args.grantScope } : {}),
          });
          return { item: toWireDeviceWork(item) };
        } catch (err) {
          throw new SvcFailure("bad", err instanceof Error ? err.message : String(err));
        }
      },
      async "devices-grants"(args, c) {
        const ownerId = resolveReadOwner(c, args.owner);
        const capGrants = listVerifiedCapGrants(ownerId, args.bot);
        const localGrants: DemosDeviceGrantItem[] = demos.devices
          .grants({ ownerId, ...(args.bot !== undefined ? { botId: args.bot } : {}) })
          .map((g) => ({
            grantId: g.grantId,
            botId: g.botId,
            ownerDid: g.ownerId,
            agentDid: g.agentDid,
            source: "local",
            can: [`${g.connector}/${g.scope}`],
            active: g.revokedAt === undefined,
            connector: g.connector,
            createdAt: g.createdAt,
            updatedAt: g.revokedAt ?? g.createdAt,
          }));
        return { grants: [...capGrants, ...localGrants] };
      },
      async "devices-revoke"(args, c) {
        const asker = requireCaller(c);
        const ownerId = resolveWriteOwner(c, args.owner);
        if (ownerId === city && (args.bot !== undefined || args.grantId?.startsWith("cap:"))) {
          if (!isCoord(asker)) throw new SvcFailure("deny", "Only coordinators can revoke city passes.");
          const key = args.grantId?.startsWith("cap:")
            ? args.grantId.slice(`cap:${city}:`.length) || cityPassKey(args.bot ?? "")
            : cityPassKey(args.bot ?? "");
          const existing = storage.existing(city)?.current(CAP_GRANT_TYPE, key);
          if (!existing || existing.header.body === null) return { revoked: false };
          const removed = await ctx.cities.remove(CAP_GRANT_TYPE, key);
          return {
            revoked: removed.stat === "ok",
            ...(removed.cid !== undefined ? { cid: removed.cid.toString() } : {}),
          };
        }
        if (args.grantId) {
          return demos.devices.revoke({ ownerId, grantId: args.grantId });
        }
        throw new SvcFailure("bad", "Provide grantId or bot to revoke.");
      },

      async "settings-get"(args, c) {
        const asker = requireCaller(c);
        const curRoster = lists.current.rosters[asker];
        const roster = curRoster ? { rosterRevision: curRoster.revision, rosterState: curRoster.state } : {};
        if (isCoord(asker)) {
          const keyState = await modelKeyCalls.state(args.check !== undefined ? { check: args.check } : {}, c);
          return { ...keyState, ...attachmentSettings(), ...roster };
        }
        if (args.check === true) {
          throw new SvcFailure("deny", "only coordinators see a service's key state");
        }
        const active = demos.engine.activeModelInfo().model;
        return {
          key: keys.key ? "ok" : "missing",
          provider: active.provider,
          model: active.modelId,
          ...attachmentSettings(),
          ...roster,
        };
      },
      async "settings-save"(args, c) {
        const asker = requireCaller(c);
        let rosterOut: { rosterRevision?: string; rosterState?: string; conflict?: boolean } = {};
        if (args.rosterState !== undefined) {
          const cur = lists.current.rosters[asker];
          if (cur?.revision && (args.rosterBase ?? "") !== cur.revision) {
            rosterOut = { rosterRevision: cur.revision, rosterState: cur.state, conflict: true };
          } else {
            const next = { revision: randomUUID().slice(0, 10), state: args.rosterState };
            lists.change({ rosters: { ...lists.current.rosters, [asker]: next } });
            rosterOut = { rosterRevision: next.revision, rosterState: next.state, conflict: false };
          }
        }
        if (args.key !== undefined) {
          if (!isCoord(asker)) throw new SvcFailure("deny", "only coordinators may set a service's key");
          const updated = await modelKeyCalls.key({ key: args.key }, c);
          return { ...updated, ...attachmentSettings(), ...rosterOut };
        }
        if (isCoord(asker)) {
          const state = await modelKeyCalls.state({}, c);
          return { ...state, ...attachmentSettings(), ...rosterOut };
        }
        const active = demos.engine.activeModelInfo().model;
        return {
          key: keys.key ? "ok" : "missing",
          provider: active.provider,
          model: active.modelId,
          ...attachmentSettings(),
          ...rosterOut,
        };
      },
    },
    isMember,
    undefined,
    {
      async *"threads-subscribe"(args, c, signal) {
        let eventCursor = args.afterEventSeq !== undefined ? Number(args.afterEventSeq) : undefined;
        let first = true;
        while (!signal.aborted) {
          const snap = await buildThreadSubscribePayload(
            {
              threadId: args.threadId,
              ...(eventCursor !== undefined
                ? { afterEventSeq: eventCursor }
                : first && args.afterSeq !== undefined
                  ? { afterSeq: args.afterSeq }
                  : {}),
              ...(args.limit !== undefined ? { limit: args.limit } : {}),
            },
            c,
          );
          first = false;
          eventCursor = snap.cursor;
          yield snap;
          if (snap.state !== "running") return;
          let wake: (() => void) | undefined;
          const offObserve = await demos.engine.observeThreadProgress(args.threadId, () => wake?.());
          const offEvent = demos.engine.collab.onThreadEvent(args.threadId, () => wake?.());
          try {
            await new Promise<void>((resolve) => {
              let settled = false;
              let timer: ReturnType<typeof setTimeout> | undefined;
              const done = () => {
                if (settled) return;
                settled = true;
                if (timer !== undefined) clearTimeout(timer);
                signal.removeEventListener("abort", done);
                resolve();
              };
              wake = done;
              signal.addEventListener("abort", done, { once: true });
              timer = setTimeout(done, 400);
              timer.unref?.();
            });
          } finally {
            offEvent();
            offObserve();
          }
        }
      },
      async *"threads-get"(args, c, signal) {
        while (!signal.aborted) {
          const snap = await buildThreadGetPayload(args, c);
          yield snap;
          if (snap.thread.state !== "running") return;
          let wake: (() => void) | undefined;
          const offObserve = await demos.engine.observeThreadProgress(args.threadId, () => wake?.());
          const offEvent = demos.engine.collab.onThreadEvent(args.threadId, () => wake?.());
          try {
            await new Promise<void>((resolve) => {
              let settled = false;
              let timer: ReturnType<typeof setTimeout> | undefined;
              const done = () => {
                if (settled) return;
                settled = true;
                if (timer !== undefined) clearTimeout(timer);
                signal.removeEventListener("abort", done);
                resolve();
              };
              wake = done;
              signal.addEventListener("abort", done, { once: true });
              timer = setTimeout(done, 400);
              timer.unref?.();
            });
          } finally {
            offEvent();
            offObserve();
          }
        }
      },
    },
  );

  ctx.svc.provide(city, demosProvider);

  ctx.effect(
    () => async () => {
      await demos.close();
    },
    "svc-city-mcp",
  );
}
