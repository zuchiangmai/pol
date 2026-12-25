import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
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
import { type AgentJobState, description as demosDescription, type PolTurnEntryKind } from "@pol/contract/svc/demos";
import type {} from "@pol/host";
import type {} from "@pol/host/http";
import type {} from "@pol/host/quota";
import { createDemosHttpHandler, DemosServer, type DemosThreadMessage, deepSeekModels } from "@pol/srv-demos";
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
  type Who,
} from "@pol/svc-kit";
import { fromJson, isValue, isValueMap, toHex, toJson, valueProblem } from "@pol/zu";
import { type Context, Service } from "cordis";
import { BotLists, type CityRoster } from "./bot-lists.ts";
import { type CityWorkService, cityWork, toAgentJobState } from "./city-work.ts";
import type { Config } from "./config.ts";
import { compileThreadDeliverables } from "./deliverables.ts";
import { assigningEditor, type CityAssigningEditor, cityView } from "./editorial.ts";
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
import { billedModels, demosMeter, payerOf } from "./usage.ts";

export { BotLists, type CityAgentEntry, type CityRoster } from "./bot-lists.ts";
export type { CityPracticeReviewInput, CityWorkInput, CityWorkReceipt, CityWorkService } from "./city-work.ts";
export { Config } from "./config.ts";
export type { CityAssigningEditor } from "./editorial.ts";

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

function answerIn(input: string | undefined): { readonly skip?: true; readonly answer?: string } {
  if (!input) return {};
  let sent: unknown;
  try {
    sent = JSON.parse(input);
  } catch {
    return { answer: input };
  }
  if (typeof sent !== "object" || sent === null) return { answer: input };
  if ("skip" in sent && sent.skip === true) return { skip: true };
  return { answer: "answer" in sent && typeof sent.answer === "string" ? sent.answer : input };
}

function toWireDemosMessage(m: DemosThreadMessage) {
  return {
    seq: m.seq,
    messageId: m.messageId,
    threadId: m.threadId,
    role: m.role,
    ...(m.authorId !== undefined ? { authorDid: m.authorId } : {}),
    ...(m.authorBotId !== undefined ? { authorBotId: m.authorBotId } : {}),
    createdAt: m.createdAt,
    blocksJson: JSON.stringify(m.blocks),
  };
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
    const httpHandler = createDemosHttpHandler(demos, (req) => memberOf(req, ctx.records, httpCtx.http.origins, isMember));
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

  const checkWho = (did: string | undefined, who: Who): boolean => did !== undefined && isWho(ctx, city, did, who);
  const isMember = (did: string | undefined): boolean => checkWho(did, readLive(config.who)) || checkWho(did, "coordinator");
  const isCoord = (did: string | undefined): boolean => checkWho(did, "coordinator");

  const decidesFor = (asker: string, ownerId: string): boolean => ownerId === asker || (ownerId === city && isCoord(asker));

  const checkAllowance = (ownerId: string, askerId: string): void => meter.check(payerOf(city, { ownerId, askerId }));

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
    if (ownerId !== asker && ownerId !== city) throw new SvcFailure("deny");
    return ownerId;
  };
  const requireArtifactReader = (c: CallContext, artifactId: string): void => {
    const asker = requireCaller(c);
    const artifact = demos.engine.artifactsAndQuestions.getArtifact(artifactId);
    if (!artifact) throw new SvcFailure("none", `Artifact ${artifactId} not found.`);
    const { ownerId, threadId } = artifact;
    if (ownerId !== asker && ownerId !== city && !demos.engine.collab.isInThread(threadId, asker)) throw new SvcFailure("deny");
  };
  const decideCard = async (c: CallContext, card: { workId: string; threadId?: string; approve: boolean; signed?: string }) => {
    const work = demos.engine.toolGate.getDeviceWork(card.workId);
    if (!work || (card.threadId ?? work.threadId) !== work.threadId) throw new SvcFailure("none", "This request is not in this thread.");
    const actorId = requireDecider(c, work.ownerId);
    try {
      return await demos.devices.submit({
        workId: card.workId,
        approve: card.approve,
        actorId,
        ...(card.signed !== undefined ? { signedPayloadJson: card.signed } : {}),
      });
    } catch (err) {
      throw new SvcFailure("bad", err instanceof Error ? err.message : String(err));
    }
  };
  const getThreadOrNone = async (threadId: string, limit?: number) => {
    try {
      return await demos.threads.get({
        threadId,
        ...(limit !== undefined ? { limit } : {}),
      });
    } catch (err) {
      if (err instanceof Error && /not found/i.test(err.message)) {
        throw new SvcFailure("none", err.message);
      }
      throw err;
    }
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

  const demosCalls = {
    ...modelKeyCalls,
    async "threads-list"(args: Parameters<Parameters<typeof provider<typeof demosDescription>>[1]["threads-list"]>[0], c: CallContext) {
      const ownerId = resolveReadOwner(c, args.owner);
      const list = await demos.threads.list({
        ownerId,
        ...(args.bot !== undefined ? { botId: args.bot } : {}),
        ...(args.limit !== undefined ? { limit: Number(args.limit) } : {}),
      });
      return {
        threads: list.map((t) => ({
          threadId: t.threadId,
          botId: t.botId,
          ownerDid: t.ownerId,
          title: t.title,
          state: t.state,
          tokens: t.tokens,
          createdAt: t.createdAt,
          updatedAt: t.updatedAt,
        })),
      };
    },
    async "threads-get"(args, c) {
      requireThreadReader(c, args.threadId);
      const view = await getThreadOrNone(args.threadId, args.limit !== undefined ? Number(args.limit) : undefined);
      return {
        thread: {
          threadId: view.thread.threadId,
          botId: view.thread.botId,
          ownerDid: view.thread.ownerId,
          title: view.thread.title,
          state: view.thread.state,
          tokens: view.thread.tokens,
          createdAt: view.thread.createdAt,
          updatedAt: view.thread.updatedAt,
        },
        messages: view.messages.map(toWireDemosMessage),
      };
    },
    async "threads-send"(args, c) {
      const asker = requireCaller(c);
      const ownerId = resolveWriteOwner(c, args.owner);
      checkAllowance(ownerId, asker);
      return demos.threads.send({
        ownerId,
        askerId: asker,
        text: args.text,
        ...(args.bot !== undefined ? { botId: args.bot } : {}),
        ...(args.threadId !== undefined ? { threadId: args.threadId } : {}),
        ...(args.soul !== undefined ? { soul: args.soul } : {}),
        ...(args.requestId !== undefined ? { requestId: args.requestId } : {}),
      });
    },
    async "threads-stop"(args, c) {
      requireDecider(c, threadOwner(args.threadId));
      return demos.threads.stop({ threadId: args.threadId });
    },
    async "threads-answer"(args, c) {
      requireDecider(c, threadOwner(args.threadId));
      return demos.threads.answer({
        threadId: args.threadId,
        questionId: args.questionId,
        answer: args.answer,
      });
    },
    async "threads-subscribe"(args, c) {
      requireThreadReader(c, args.threadId);
      const sub = await demos.threads.subscribe({
        threadId: args.threadId,
        ...(args.afterSeq !== undefined ? { afterSeq: Number(args.afterSeq) } : {}),
      });
      return {
        threadId: sub.threadId,
        state: sub.state,
        cursor: sub.cursor,
        messages: sub.messages.map(toWireDemosMessage),
      };
    },
    async "bots-list"(args, c) {
      const ownerId = resolveReadOwner(c, args.owner);
      return {
        bots: demos.bots.list({ ownerId }).map((b) => ({
          botId: b.botId,
          ownerDid: b.ownerId,
          agentDid: b.agentDid,
          memoryCount: b.memoryCount,
          routineCount: b.routineCount,
          skillCount: b.skillCount,
          updatedAt: b.updatedAt,
        })),
      };
    },
    async "bots-get"(args, c) {
      const ownerId = resolveReadOwner(c, args.owner);
      const d = demos.bots.get({ ownerId, botId: args.bot });
      return {
        bot: {
          botId: d.bot.botId,
          ownerDid: d.bot.ownerId,
          agentDid: d.bot.agentDid,
          memoryCount: d.bot.memoryCount,
          routineCount: d.bot.routineCount,
          skillCount: d.bot.skillCount,
          updatedAt: d.bot.updatedAt,
        },
        soul: d.soul,
        memoriesJson: JSON.stringify(d.memories),
        skillsJson: JSON.stringify(d.skills),
      };
    },
    async "bots-update"(args, c) {
      const asker = requireCaller(c);
      const ownerId = resolveWriteOwner(c, args.owner);
      let updated = demos.bots.update({
        ownerId,
        actorId: asker,
        botId: args.bot,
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
      return {
        bot: {
          botId: updated.botId,
          ownerDid: updated.ownerId,
          agentDid: updated.agentDid,
          memoryCount: updated.memoryCount,
          routineCount: updated.routineCount,
          skillCount: updated.skillCount,
          updatedAt: updated.updatedAt,
        },
      };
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
      });
      return {
        bot: {
          botId: promoted.botId,
          ownerDid: promoted.ownerId,
          agentDid: promoted.agentDid,
          memoryCount: promoted.memoryCount,
          routineCount: promoted.routineCount,
          skillCount: promoted.skillCount,
          updatedAt: promoted.updatedAt,
        },
      };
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
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        })),
      };
    },
    async "routines-upsert"(args, c) {
      const ownerId = resolveWriteOwner(c, args.owner);
      const r = demos.routines.upsert({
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
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        },
      };
    },
    async "routines-remove"(args, c) {
      const ownerId = resolveWriteOwner(c, args.owner);
      return demos.routines.remove({ ownerId, id: args.id });
    },
    async "devices-pending"(args, c) {
      const ownerId = resolveReadOwner(c, args.owner);
      return {
        items: demos.devices.pending({ ownerId, ...(args.threadId !== undefined ? { threadId: args.threadId } : {}) }).map((w) => ({
          workId: w.workId,
          threadId: w.threadId,
          botId: w.botId,
          connector: w.connector,
          action: w.action,
          summary: w.summary,
          payloadJson: w.payloadJson,
          status: w.status,
          createdAt: w.createdAt,
          updatedAt: w.updatedAt,
        })),
      };
    },
    async "devices-submit"(args, c) {
      const w = await decideCard(c, {
        workId: args.workId,
        approve: args.approve,
        ...(args.signedPayloadJson !== undefined ? { signed: args.signedPayloadJson } : {}),
      });
      return {
        item: {
          workId: w.workId,
          threadId: w.threadId,
          botId: w.botId,
          connector: w.connector,
          action: w.action,
          summary: w.summary,
          payloadJson: w.payloadJson,
          status: w.status,
          createdAt: w.createdAt,
          updatedAt: w.updatedAt,
        },
      };
    },
  } satisfies Partial<Parameters<typeof provider<typeof demosDescription>>[1]>;

  const receipts = new Map<string, { operation: string; job: string; state: AgentJobState; createdAt: number }>();

  const buildAgentEntries = (messages: readonly DemosThreadMessage[]) => {
    const entries: {
      entryId: number;
      kind: PolTurnEntryKind;
      at: number;
      text?: string;
      callId?: string;
      tool?: string;
      isError?: boolean;
      data?: string;
    }[] = [];
    let nextId = 1;
    for (const m of messages) {
      if (m.role === "user") {
        const txt = m.blocks
          .filter((b): b is Extract<(typeof m.blocks)[number], { kind: "text" }> => b.kind === "text")
          .map((b) => b.text)
          .join("\n");
        entries.push({ entryId: nextId++, kind: "user", at: m.createdAt, text: txt });
        continue;
      }
      for (const b of m.blocks) {
        if (b.kind === "steps") {
          for (const st of b.steps) {
            entries.push({
              entryId: nextId++,
              kind: "tool_call",
              at: m.createdAt,
              callId: st.callId,
              tool: st.tool,
              text: st.summary,
              ...(st.failed ? { isError: true } : {}),
            });
          }
        } else if (b.kind === "text") {
          entries.push({ entryId: nextId++, kind: "assistant", at: m.createdAt, text: b.text });
        } else if (b.kind === "artifact") {
          entries.push({
            entryId: nextId++,
            kind: "deliverable",
            at: m.createdAt,
            text: `${b.name} (v${b.version})`,
            data: JSON.stringify(b),
          });
        } else if (b.kind === "question") {
          entries.push({
            entryId: nextId++,
            kind: "question",
            at: m.createdAt,
            callId: b.questionId,
            text: b.prompt,
            data: JSON.stringify(b),
          });
        } else if (b.kind === "device_work") {
          entries.push({
            entryId: nextId++,
            kind: "approval",
            at: m.createdAt,
            callId: b.workId,
            tool: `${b.connector}/${b.action}`,
            text: b.summary,
            data: b.payloadJson,
          });
        }
      }
    }
    return entries;
  };

  const sliceEntriesWindow = <T extends { readonly entryId: number }>(
    all: readonly T[],
    opts: {
      readonly limit?: number | bigint;
      readonly afterEntryId?: number | bigint;
      readonly fromEntryId?: number | bigint;
      readonly beforeEntryId?: number | bigint;
    },
  ): { readonly entries: T[]; readonly hasMoreBefore: boolean; readonly hasMoreAfter: boolean } => {
    const max = Math.max(1, Number(opts.limit ?? 100));
    if (opts.afterEntryId !== undefined) {
      const afterId = Number(opts.afterEntryId);
      const after = all.filter((e) => e.entryId > afterId);
      return {
        entries: after.slice(0, max),
        hasMoreBefore: all.some((e) => e.entryId <= afterId),
        hasMoreAfter: after.length > max,
      };
    }
    if (opts.fromEntryId !== undefined) {
      const from = Number(opts.fromEntryId);
      const after = all.filter((e) => e.entryId >= from);
      return {
        entries: after.slice(0, max),
        hasMoreBefore: all.some((e) => e.entryId < from),
        hasMoreAfter: after.length > max,
      };
    }
    if (opts.beforeEntryId !== undefined) {
      const before = Number(opts.beforeEntryId);
      const prior = all.filter((e) => e.entryId < before);
      return {
        entries: prior.slice(-max),
        hasMoreBefore: prior.length > max,
        hasMoreAfter: all.some((e) => e.entryId >= before),
      };
    }
    return {
      entries: all.slice(-max),
      hasMoreBefore: all.length > max,
      hasMoreAfter: false,
    };
  };

  const viewRevisionTracker = new Map<string, { sig: string; rev: number }>();
  const nextViewRevision = (job: string, sig: string, minFloor: number): number => {
    const prev = viewRevisionTracker.get(job);
    if (prev && prev.sig === sig) return Math.max(prev.rev, minFloor);
    const rev = Math.max((prev?.rev ?? 0) + 1, minFloor);
    viewRevisionTracker.set(job, { sig, rev });
    return rev;
  };

  const buildAgentViewSnapshot = async (
    job: string,
    args: { readonly limit?: number | bigint; readonly fromEntryId?: number | bigint; readonly beforeEntryId?: number | bigint },
    c: CallContext,
    isStreamFrame: boolean,
  ) => {
    requireThreadReader(c, job);
    const limit = Number(args.limit ?? 100);
    const fetchMax = Math.max(limit * 3, 120);
    const view = await getThreadOrNone(job, fetchMax);
    const [pendingDevice, pendingQuestion, runSnap] = await Promise.all([
      Promise.resolve(demos.devices.pending({ ownerId: view.thread.ownerId, threadId: job }).at(-1)),
      Promise.resolve(demos.engine.artifactsAndQuestions.listPendingQuestions(job)[0]),
      demos.engine.inspectThreadRun(job, fetchMax),
    ]);

    const artifacts = demos.artifacts.list({ ownerId: view.thread.ownerId, threadId: job });
    const compiled = compileThreadDeliverables({
      artifacts,
      readBytes: (artifactId) => demos.engine.artifactsAndQuestions.readArtifactBytes(artifactId)?.bytes,
      workspaceDir: demos.engine.vmPool.botWorkspaceDir(view.thread.ownerId, view.thread.botId),
      blobsStore: demosBlobs,
      hostBlobSize: (cid) =>
        statSync(join(storage.root, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString()), { throwIfNoEntry: false })?.size,
    });

    const allEntries =
      runSnap.entries.length > 0
        ? runSnap.entries.flatMap((e) => {
            const baseEntry = {
              entryId: e.entryId * 2,
              kind: e.kind as PolTurnEntryKind,
              at: e.at,
              ...(e.requestId ? { requestId: e.requestId } : {}),
              ...(e.text !== undefined ? { text: e.text } : {}),
              ...(e.mode !== undefined ? { mode: e.mode } : {}),
              ...(e.callId !== undefined ? { callId: e.callId } : {}),
              ...(e.tool !== undefined ? { tool: e.tool } : {}),
              ...(e.isError ? { isError: true } : {}),
              ...(e.data !== undefined ? { data: e.data } : {}),
            };
            const deliv = e.artifactId ? compiled.latestByArtifactId.get(e.artifactId) : undefined;
            if (!deliv) return [baseEntry];
            return [
              baseEntry,
              {
                entryId: e.entryId * 2 + 1,
                kind: "deliverable" as PolTurnEntryKind,
                at: e.at,
                text: deliv.title,
                data: JSON.stringify({
                  id: deliv.id,
                  kind: deliv.kind,
                  title: deliv.title,
                }),
              },
            ];
          })
        : buildAgentEntries(view.messages);
    const sliced = sliceEntriesWindow(allEntries, args);
    const entries = sliced.entries;

    const lastAssistant = [...allEntries].reverse().find((e) => e.kind === "assistant");
    const lastUserMessage = [...view.messages].reverse().find((m) => m.role === "user");
    const activePendingDevice =
      pendingDevice && (!lastUserMessage || pendingDevice.createdAt >= lastUserMessage.createdAt) ? pendingDevice : undefined;
    const st = toAgentJobState(view.thread.state, activePendingDevice !== undefined);
    const tokens = Math.max(view.thread.tokens, runSnap.tokens);
    const livePayload =
      st === "running"
        ? runSnap.live
          ? {
              phase: runSnap.live.phase,
              ...(runSnap.live.text !== undefined ? { text: runSnap.live.text } : {}),
              ...(runSnap.live.tools ? { tools: runSnap.live.tools.map((t) => ({ ...t })) } : {}),
              ...(runSnap.live.retryAt !== undefined ? { retryAt: runSnap.live.retryAt } : {}),
              ...(runSnap.live.compacting !== undefined ? { compacting: runSnap.live.compacting } : {}),
            }
          : { phase: "thinking" as const }
        : st === "waiting_approval" && runSnap.live?.tools?.length
          ? { phase: "tool" as const, tools: runSnap.live.tools.map((t) => ({ ...t })) }
          : undefined;
    const failureText =
      st === "failed"
        ? runSnap.runFailure?.detail?.trim() ||
          (runSnap.runFailure ? `Run ended without answer (${runSnap.runFailure.reason}).` : undefined)
        : undefined;
    const failureKind = st === "failed" && runSnap.runFailure?.reason === "turn_limit" ? "no_progress" : undefined;
    const stopReasonText = st === "stopped" ? runSnap.runFailure?.detail?.trim() || "stopped by user" : undefined;
    const revSig = JSON.stringify([
      view.cursor,
      st,
      tokens,
      entries.length,
      entries.at(-1)?.entryId ?? 0,
      livePayload ?? null,
      failureText ?? "",
      stopReasonText ?? "",
      activePendingDevice?.workId ?? "",
      pendingQuestion?.questionId ?? "",
      compiled.deliverables.map((d) => `${d.id}:${d.kind}:${d.title}:${d.blobs?.length ?? 0}`),
    ]);
    const revision = nextViewRevision(job, revSig, view.cursor * 2 + (st === "running" ? 0 : 1));

    return {
      job,
      ...(runSnap.conversationId !== undefined ? { conversationId: runSnap.conversationId * 1000 + 3 } : {}),
      revision,
      meta: {
        state: st,
        owner: view.thread.ownerId,
        bot: view.thread.botId,
        role: "general",
        steps: allEntries.filter((e) => e.kind === "tool_call").length,
        tokens,
        createdAt: view.thread.createdAt,
        updatedAt: view.thread.updatedAt,
        inChat: true,
        hasBackgroundOrigin: false,
        ...(lastAssistant?.text ? { text: lastAssistant.text } : {}),
        ...(failureText ? { error: failureText } : {}),
        ...(failureKind ? { errorKind: failureKind } : {}),
        ...(stopReasonText ? { stopReason: stopReasonText } : {}),
        ...(isStreamFrame ? {} : { pollMs: st === "running" ? 350 : 5000 }),
      },
      entries,
      hasMoreBefore: runSnap.hasMoreBefore || sliced.hasMoreBefore,
      ...(sliced.hasMoreAfter ? { hasMoreAfter: true } : {}),
      ...(livePayload ? { live: livePayload } : {}),
      ...(activePendingDevice
        ? {
            pending: {
              callId: activePendingDevice.workId,
              tool: `${activePendingDevice.connector}/${activePendingDevice.action}`,
              input: activePendingDevice.payloadJson,
            },
          }
        : {}),
      ...(pendingQuestion
        ? {
            question: {
              callId: pendingQuestion.questionId,
              prompt: pendingQuestion.prompt,
              options: [...pendingQuestion.options],
            },
          }
        : {}),
      deliverables: compiled.deliverables,
    };
  };

  const demosProvider = provider(
    demosDescription,
    {
      ...demosCalls,
      async upload(args, c) {
        const asker = requireCaller(c);
        const uploaded = demos.artifacts.upload({
          ownerId: asker,
          name: args.name,
          mime: args.mime,
          bytes: args.bytes,
        });
        return {
          uploadId: uploaded.artifact.artifactId,
          size: args.bytes.byteLength,
          mime: args.mime,
          offset: args.bytes.byteLength,
          complete: args.done !== false,
        };
      },
      async start(args, c) {
        const asker = requireCaller(c);
        const ownerId = resolveWriteOwner(c, args.owner);
        checkAllowance(ownerId, asker);
        const botId = args.bot?.trim() || "demos";
        const reqId = args.requestId ?? args.id;
        const thread =
          args.continueBot === true
            ? demos.threads.create({ ownerId, botId, isHome: true })
            : demos.threads.create({ ownerId, botId, isHome: false, title: args.ask.slice(0, 64) });
        const res = await demos.threads.send({
          ownerId,
          askerId: asker,
          botId,
          threadId: thread.threadId,
          text: args.ask,
          ...(args.soul !== undefined ? { soul: args.soul } : {}),
          ...(reqId !== undefined ? { requestId: reqId } : {}),
        });
        const st = toAgentJobState(res.state, false);
        if (reqId) receipts.set(reqId, { operation: "start", job: res.threadId, state: st, createdAt: Date.now() });
        return {
          job: res.threadId,
          state: st,
          bot: botId,
          owner: ownerId,
          role: args.role ?? "general",
        };
      },
      async view(args, c) {
        return buildAgentViewSnapshot(args.job, args, c, false);
      },
      async entries(args, c) {
        const snap = await buildAgentViewSnapshot(args.job, args, c, false);
        return {
          job: args.job,
          entries: snap.entries,
          hasMoreBefore: snap.hasMoreBefore,
          hasMoreAfter: snap.hasMoreAfter === true,
        };
      },
      async approve(args, c) {
        if (args.callId.startsWith("q_")) {
          requireDecider(c, threadOwner(args.job));
          const { skip, answer = args.allow ? "yes" : "no" } = answerIn(args.input);
          const res = skip
            ? await demos.threads.stop({ threadId: args.job })
            : await demos.threads.answer({ threadId: args.job, questionId: args.callId, answer });
          const st = toAgentJobState(res.state, false);
          if (args.requestId) receipts.set(args.requestId, { operation: "approve", job: args.job, state: st, createdAt: Date.now() });
          return { job: args.job, state: st };
        }
        await decideCard(c, {
          workId: args.callId,
          threadId: args.job,
          approve: args.allow,
          ...(args.input !== undefined ? { signed: args.input } : {}),
        });
        const view = await demos.threads.get({ threadId: args.job, limit: 1 });
        const st = toAgentJobState(view.thread.state, false);
        if (args.requestId) receipts.set(args.requestId, { operation: "approve", job: args.job, state: st, createdAt: Date.now() });
        return { job: args.job, state: st };
      },
      async say(args, c) {
        const view = await getThreadOrNone(args.job, 1);
        const asker = requireDecider(c, view.thread.ownerId);
        checkAllowance(view.thread.ownerId, asker);
        const res = await demos.threads.send({
          ownerId: view.thread.ownerId,
          askerId: asker,
          botId: view.thread.botId,
          threadId: args.job,
          text: args.text,
          ...(args.soul !== undefined ? { soul: args.soul } : {}),
          ...(args.requestId !== undefined ? { requestId: args.requestId } : {}),
        });
        const st = toAgentJobState(res.state, false);
        if (args.requestId) receipts.set(args.requestId, { operation: "say", job: args.job, state: st, createdAt: Date.now() });
        return { job: args.job, state: st };
      },
      async stop(args, c) {
        requireDecider(c, threadOwner(args.job));
        await demos.threads.stop({ threadId: args.job });
        if (args.requestId) receipts.set(args.requestId, { operation: "stop", job: args.job, state: "stopped", createdAt: Date.now() });
        return { job: args.job, state: "stopped" };
      },
      async list(args, c) {
        const ownerId = resolveReadOwner(c, args.owner);
        const threads = await demos.threads.list({
          ownerId,
          ...(args.bot !== undefined ? { botId: args.bot } : {}),
          ...(args.limit !== undefined ? { limit: Number(args.limit) } : {}),
        });
        return {
          jobs: threads.map((t) => ({
            job: t.threadId,
            bot: t.botId,
            owner: t.ownerId,
            role: "general",
            state: toAgentJobState(t.state, false),
            ask: t.title,
            steps: 0,
            tokens: t.tokens,
            createdAt: t.createdAt,
            updatedAt: t.updatedAt,
          })),
        };
      },
      async checkpoints(args) {
        return { job: args.job, checkpoints: [] };
      },
      async restore(args) {
        return { job: args.job, state: "done", restoredSeq: Number(args.seq) };
      },
      async receipt(args, c) {
        const asker = requireCaller(c);
        const mayRead = (threadId: string): boolean => [asker, city].includes(demos.engine.collab.getThread(threadId)?.ownerId ?? "");
        const hit = receipts.get(args.requestId);
        if (hit && mayRead(hit.job)) {
          const liveState = await demos.engine.computeThreadState(hit.job).catch(() => undefined);
          return {
            found: true,
            operation: hit.operation,
            job: hit.job,
            state: liveState ? toAgentJobState(liveState, false) : hit.state,
            createdAt: hit.createdAt,
          };
        }
        const dbHit = demos.engine.collab.findThreadByRequestId(args.requestId);
        if (!dbHit || !mayRead(dbHit.threadId)) return { found: false };
        return {
          found: true,
          operation: "say",
          job: dbHit.threadId,
          state: toAgentJobState(dbHit.state, false),
          createdAt: dbHit.createdAt,
        };
      },
      async "bot-home"(args, c) {
        const ownerId = resolveReadOwner(c, args.owner);
        const detail = demos.bots.get({ ownerId, botId: args.bot });
        const home = demos.engine.collab.findHomeThread(ownerId, args.bot);
        const state = home ? toAgentJobState(await demos.engine.computeThreadState(home.threadId), false) : undefined;
        return {
          bot: args.bot,
          owner: ownerId,
          ...(home ? { job: home.threadId } : {}),
          ...(state ? { state } : {}),
          unread: home?.unread ?? 0,
          memoryCount: detail.bot.memoryCount,
          routineCount: detail.bot.routineCount,
          updatedAt: detail.bot.updatedAt,
        };
      },
      async "bots-status"(args, c) {
        const ownerId = resolveReadOwner(c, args.owner);
        const bots = demos.bots.list({ ownerId });
        return {
          bots: await Promise.all(
            bots.map(async (b) => {
              const home = demos.engine.collab.findHomeThread(ownerId, b.botId);
              const state = home ? toAgentJobState(await demos.engine.computeThreadState(home.threadId), false) : undefined;
              return {
                bot: b.botId,
                owner: ownerId,
                ...(home ? { job: home.threadId } : {}),
                ...(state ? { state } : {}),
                unread: home?.unread ?? 0,
                memoryCount: b.memoryCount,
                routineCount: b.routineCount,
                updatedAt: b.updatedAt,
              };
            }),
          ),
        };
      },
      async "memory-list"(args, c) {
        const ownerId = resolveReadOwner(c, args.cityBot ? city : undefined);
        const detail = demos.bots.get({ ownerId, botId: args.bot ?? "demos" });
        return {
          memories: detail.memories.map((m) => ({
            id: m.id,
            bot: args.bot ?? "demos",
            topic: m.topic,
            text: m.text,
            updatedAt: m.updatedAt,
          })),
        };
      },
      async "memory-save"(args, c) {
        const asker = requireCaller(c);
        const ownerId = args.cityBot ? resolveWriteOwner(c, city) : asker;
        const botId = args.bot ?? "demos";
        const topic = args.topic?.trim() || "General";
        demos.bots.update({
          ownerId,
          actorId: asker,
          botId,
          memoryOpsJson: JSON.stringify([{ action: "add", text: `${topic}: ${args.text}` }]),
        });
        const latest = demos.bots.get({ ownerId, botId }).memories.slice(-1)[0];
        return {
          memory: {
            id: latest?.id ?? randomUUID().slice(0, 8),
            bot: botId,
            topic,
            text: args.text,
            updatedAt: Date.now(),
          },
        };
      },
      async "memory-delete"(args, c) {
        const asker = requireCaller(c);
        const ownerId = args.cityBot ? resolveWriteOwner(c, city) : asker;
        const botId = args.bot ?? "demos";
        const target = demos.bots.get({ ownerId, botId }).memories.find((m) => m.id === args.id);
        if (!target) return { deleted: false };
        demos.bots.update({
          ownerId,
          actorId: asker,
          botId,
          memoryOpsJson: JSON.stringify([{ action: "remove", oldText: target.text }]),
        });
        return { deleted: true };
      },
      async "routine-list"(args, c) {
        const ownerId = resolveReadOwner(c, args.owner);
        return {
          routines: demos.routines.list({ ownerId, ...(args.bot !== undefined ? { botId: args.bot } : {}) }).map((r) => ({
            id: r.id,
            bot: r.botId,
            owner: r.ownerId,
            role: "general",
            name: r.name,
            prompt: r.prompt,
            enabled: r.enabled,
            triggerKind: r.eventType ? ("event" as const) : ("schedule" as const),
            ...(r.schedule !== undefined ? { schedule: r.schedule } : {}),
            timezone: r.timezone,
            ...(r.eventType !== undefined ? { eventType: r.eventType } : {}),
            ...(r.lastRunAt !== undefined ? { lastRunAt: r.lastRunAt } : {}),
            ...(r.lastThreadId !== undefined ? { lastJob: r.lastThreadId } : {}),
            createdAt: r.createdAt,
            updatedAt: r.updatedAt,
          })),
        };
      },
      async "routine-save"(args, c) {
        const ownerId = resolveWriteOwner(c, args.owner);
        const r = demos.routines.upsert({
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
            bot: r.botId,
            owner: r.ownerId,
            role: "general",
            name: r.name,
            prompt: r.prompt,
            enabled: r.enabled,
            triggerKind: r.eventType ? ("event" as const) : ("schedule" as const),
            ...(r.schedule !== undefined ? { schedule: r.schedule } : {}),
            timezone: r.timezone,
            ...(r.eventType !== undefined ? { eventType: r.eventType } : {}),
            createdAt: r.createdAt,
            updatedAt: r.updatedAt,
          },
        };
      },
      async "routine-delete"(args, c) {
        const ownerId = resolveWriteOwner(c, args.owner);
        return { deleted: demos.routines.remove({ ownerId, id: args.id }).removed };
      },
      async "routine-run"(args, c) {
        const ownerId = resolveWriteOwner(c, args.owner);
        const res = await demos.routines.run({ ownerId, id: args.id });
        return {
          ...(res.threadId !== undefined ? { job: res.threadId } : {}),
          state: toAgentJobState(res.state, false),
          ...(res.skipped ? { skipped: true } : {}),
        };
      },
      async "skill-list"(args, c) {
        const ownerId = resolveReadOwner(c, args.cityBot ? city : undefined);
        const skills = demos.bots.get({ ownerId, botId: args.bot ?? "demos" }).skills;
        return {
          skills: skills.map((s) => ({
            slug: s.slug,
            revision: s.revision,
            name: s.name,
            summary: s.summary,
            steps: [...s.steps],
            learned: false,
            canRestore: s.canRestore,
          })),
        };
      },
      async "skill-change"(args, c) {
        const asker = requireCaller(c);
        const ownerId = args.cityBot ? resolveWriteOwner(c, city) : asker;
        const botId = args.bot ?? "demos";
        demos.bots.update({
          ownerId,
          actorId: asker,
          botId,
          skillChangeJson: JSON.stringify({
            slug: args.slug || randomUUID().slice(0, 8),
            action: args.action,
            ...(args.name !== undefined ? { name: args.name } : {}),
            ...(args.summary !== undefined ? { summary: args.summary } : {}),
            ...(args.steps !== undefined ? { steps: args.steps } : {}),
          }),
        });
        const skills = demos.bots.get({ ownerId, botId }).skills;
        return {
          skills: skills.map((s) => ({
            slug: s.slug,
            revision: s.revision,
            name: s.name,
            summary: s.summary,
            steps: [...s.steps],
            learned: false,
            canRestore: s.canRestore,
          })),
        };
      },
      async "roster-read"(_args, c) {
        const asker = requireCaller(c);
        const cur = lists.current.rosters[asker];
        return cur ? { ...cur, conflict: false } : { revision: "", state: "", conflict: false };
      },
      async "roster-save"(args, c) {
        const asker = requireCaller(c);
        const cur = lists.current.rosters[asker];
        if (cur?.revision && args.base !== cur.revision) return { ...cur, conflict: true };
        const next = { revision: randomUUID().slice(0, 10), state: args.state };
        lists.change({ rosters: { ...lists.current.rosters, [asker]: next } });
        return { ...next, conflict: false };
      },
      async "study-read"(args, c) {
        const asker = requireCaller(c);
        const cur = lists.current.studies[`${asker}:${args.bot}`];
        return { revision: cur?.revision ?? "", state: cur?.state ?? "", learned: "[]", pending: false, conflict: false };
      },
      async "study-save"(args, c) {
        const asker = requireCaller(c);
        const key = `${asker}:${args.bot}`;
        const cur = lists.current.studies[key];
        if (cur?.revision && args.base !== cur.revision) {
          return { ...cur, learned: "[]", pending: false, conflict: true };
        }
        const next = { revision: randomUUID().slice(0, 10), state: args.state };
        lists.change({ studies: { ...lists.current.studies, [key]: next } });
        return { ...next, learned: "[]", pending: false, conflict: false };
      },
      async "pass-list"() {
        return { passes: [] };
      },
      async "pass-grant"() {
        throw new SvcFailure("bad", "Use devices.submit or sign cap/grant on device.");
      },
      async "pass-revoke"() {
        return { revoked: false };
      },
      async "im-guide"() {
        throw new SvcFailure("bad", "Telegram channel is disabled in v1.");
      },
      async "im-confirm"() {
        throw new SvcFailure("bad", "Telegram channel is disabled in v1.");
      },
      async "im-list"() {
        return { channels: [] };
      },
      async "im-connect"() {
        throw new SvcFailure("bad", "Telegram channel is disabled in v1.");
      },
      async "im-toggle"() {
        throw new SvcFailure("bad", "Telegram channel is disabled in v1.");
      },
      async "im-disconnect"() {
        return { disconnected: false };
      },
      async "mail-list"() {
        return { items: [] };
      },
      async "mail-act"(args, c) {
        const asker = requireCaller(c);
        const now = Date.now();
        return {
          item: {
            id: args.id ?? `mail_${randomUUID().slice(0, 10)}`,
            from: asker,
            to: args.to ?? asker,
            kind: args.kind ?? "ask",
            text: args.text ?? "",
            state: args.action === "send" ? "sent" : "replied",
            job: "",
            bot: args.bot ?? "demos",
            answer: "",
            reply: args.text ?? "",
            createdAt: now,
            updatedAt: now,
          },
        };
      },
      async "publish-archive"() {
        throw new SvcFailure("bad", "Publish via MCP pol/records_publish.");
      },
      async "publish-notice"() {
        throw new SvcFailure("bad", "Publish via MCP pol/records_publish.");
      },
    },
    undefined,
    undefined,
    {
      async *view(args, c, signal) {
        while (!signal.aborted) {
          const snap = await buildAgentViewSnapshot(args.job, args, c, true);
          yield snap;
          if (snap.meta.state !== "running" && snap.meta.state !== "queued") {
            return;
          }
          let wake: (() => void) | undefined;
          const offObserve = await demos.engine.observeThreadProgress(args.job, () => wake?.());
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
