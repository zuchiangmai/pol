import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { field, fields, type LiveFields } from "@pol/boot/config";
import { CORS } from "@pol/boot/http";
import {
  type ActionOutcome,
  type CommandEnv,
  type CommandMeta,
  commandDescriptorOf,
  commandToolsJsonSchema,
  isCommandSpec,
} from "@pol/contract/outcome";
import { type AgentJobState, description as agentDescription, type PolTurnEntryKind } from "@pol/contract/svc/agent";
import { description as demosDescription } from "@pol/contract/svc/demos";
import { CITY_FEED_AGENT, CITY_RECAP_AGENT, CITY_REPLAY_AGENT } from "@pol/contract/svc/workflow";
import type {} from "@pol/host";
import type {} from "@pol/host/cities";
import type {} from "@pol/host/http";
import type {} from "@pol/host/records";
import { createDemosHttpHandler, DemosServer, type DemosThreadMessage, type DemosThreadState, ensureAgentIdentity } from "@pol/srv-demos";
import {
  type AiSubCapability,
  type CallContext,
  isWho,
  KeyState,
  keyCalls,
  operatedCity,
  provider,
  SvcFailure,
  type Who,
} from "@pol/svc-kit";
import {
  checkStatement,
  fromJson,
  isValue,
  isValueMap,
  NonceStore,
  originOf,
  readAuthorization,
  toHex,
  toJson,
  valueProblem,
} from "@pol/zu";
import { type Context, Service } from "cordis";
import { compileThreadDeliverables } from "./deliverables.ts";
import {
  createPolMcpConnector,
  type DemosWireContext,
  executeApprovedPolDeviceWork,
  isPrivateRecordType,
  type RegisteredPluginTool,
  readBodyMap,
  toJsonValue,
} from "./pol-mcp.ts";

export interface CityAgentEntry {
  readonly id: string;
  readonly name: string;
  readonly duty: string;
  readonly status: "active" | "paused" | "revoked";
  readonly revision: number;
}

export interface CityRoster {
  readonly city: string;
  get(id: string): CityAgentEntry | undefined;
  list(): readonly CityAgentEntry[];
  initialize(legacy: readonly unknown[], defaults?: readonly unknown[]): void;
  migrateBuiltIns(defaults: {
    replay: Pick<CityAgentEntry, "name" | "duty">;
    recap: Pick<CityAgentEntry, "name" | "duty">;
    feed: Pick<CityAgentEntry, "name" | "duty">;
  }): void;
  add(agent: Pick<CityAgentEntry, "id" | "name" | "duty">): void;
  update(id: string, revision: number, patch: Pick<CityAgentEntry, "name" | "duty">): CityAgentEntry;
  setStatus(id: string, revision: number, status: CityAgentEntry["status"], changed?: () => void): void;
}

export interface CityWorkInput {
  readonly requestId: string;
  readonly agentId: string;
  readonly prompt: string;
  readonly budgetMicros?: number;
  readonly groupMessage?: boolean;
  readonly practice?: "record" | "report";
  readonly replyTo?: { readonly coordinator: string; readonly bot: string; readonly revision?: string };
  readonly authorized?: () => boolean;
}

export interface CityWorkReceipt {
  readonly requestId: string;
  readonly agentId: string;
  readonly job: string;
  readonly task: string;
  readonly city: string;
  readonly owner: string;
  readonly payer: string;
  readonly bot?: string;
  readonly state: AgentJobState;
  readonly text: string;
  readonly error?: string;
  readonly spent: number;
  readonly held: number;
  readonly pending: number;
  readonly unresolved: number;
  readonly attempts: number;
  readonly tokens: number;
}

export interface CityWorkService {
  persist(): Promise<void>;
  primary(coordinator: string): string | undefined;
  primaryBinding(coordinator: string): { readonly bot: string; readonly revision: string } | undefined;
  submit(input: CityWorkInput): CityWorkReceipt;
  get(requestId: string): CityWorkReceipt | undefined;
  stop(requestId: string): CityWorkReceipt | undefined;
}

export interface CityAssigningEditor {
  manage(city: string, read?: unknown): (() => void) | undefined;
  progress(city: string, me: string, now: number, read?: unknown): readonly unknown[];
}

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

  register(spec: AgentToolRegistration): () => void {
    return this.ctx.effect(() => {
      const cmd = spec.command;
      const cmdCandidate: unknown = cmd;
      if (cmd && isCommandSpec(cmdCandidate)) {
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
            if (spec.who && !isWho(this.ctx, this.cityName, wireCtx.askerId, spec.who)) {
              throw new Error(`Caller lacks required role (${spec.who}) for ${spec.name}.`);
            }
            if (spec.personal && wireCtx.ownerId !== wireCtx.askerId) {
              throw new Error("Use your own personal assistant for this command.");
            }
            if (!readOnly && !wireCtx.hasLocalGrant) {
              return {
                requiresDeviceWork: {
                  summary: `Approve running ${plugin}/${spec.name}`,
                  payload: {
                    kind: "pol_plugin_command",
                    plugin,
                    tool: spec.name,
                    ownerDid: wireCtx.ownerId,
                    askerDid: wireCtx.askerId,
                    arguments: rawInput,
                  },
                },
              };
            }
            const parsed = fromJson(rawInput);
            if (!isValueMap(parsed)) throw new Error("Command arguments must be an object.");
            const argProblem = valueProblem(descriptor.args, parsed);
            if (argProblem) throw new Error(argProblem);
            const signal = AbortSignal.timeout(60_000);
            const outcome = await runCommand(parsed, {
              app: plugin,
              city: this.cityName,
              asker: wireCtx.askerId,
              signal,
              ...(spec.personal
                ? {
                    personalJob: wireCtx.threadId,
                    ownsPersonalJob: (id: string) => id === wireCtx.threadId && wireCtx.ownerId === wireCtx.askerId,
                  }
                : {}),
            });
            if (!outcome.ok) {
              return { ...outcome.error, error: outcome.error.messageKey };
            }
            const data = outcome.data ?? null;
            if (!isValue(data) || (descriptor.ret && valueProblem(descriptor.ret, data))) {
              throw new Error("Invalid plugin command output.");
            }
            return toJson(data);
          },
        });
      } else if (typeof spec.execute === "function") {
        const execFn = spec.execute.bind(spec);
        this.pluginTools.set(spec.name, {
          name: spec.name,
          ...(spec.description !== undefined ? { description: spec.description } : {}),
          ...(spec.parameters !== undefined ? { parameters: spec.parameters } : {}),
          readOnly: true,
          execute: (args, wireCtx) => execFn(args, { asker: wireCtx.askerId }),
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

  constructor(ctx: Context, work: CityWorkService, cityRoster: CityRoster) {
    super(ctx, "agent");
    this.work = work;
    this.cityRoster = cityRoster;
    this.assigningEditor = {
      manage: () => undefined,
      progress: () => [],
    };
  }
}

export const name = "agent";
export const inject = ["svc", "cities", "records"];

export interface Config {
  readonly model: string;
  readonly base: string;
}

export const Config = fields<Config>({
  model: field.string("deepseek-flash"),
  base: field.string("https://api.deepseek.com"),
});

function toAgentJobState(state: DemosThreadState, hasPendingDevice: boolean): AgentJobState {
  if (hasPendingDevice || state === "waiting_input") return "waiting_approval";
  if (state === "running") return "running";
  if (state === "failed") return "failed";
  if (state === "stopped") return "stopped";
  return "done";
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

function ensureHostRosterTables(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS pol_agent_rosters (
      city TEXT NOT NULL,
      owner_did TEXT NOT NULL,
      revision TEXT NOT NULL,
      state TEXT NOT NULL,
      PRIMARY KEY (city, owner_did)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS pol_agent_studies (
      city TEXT NOT NULL,
      owner_did TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      revision TEXT NOT NULL,
      state TEXT NOT NULL,
      PRIMARY KEY (city, owner_did, bot_id)
    ) STRICT;
  `);
}

function createSqliteCityRoster(db: DatabaseSync, city: string): CityRoster {
  ensureHostRosterTables(db);
  const builtIns: CityAgentEntry[] = [
    { id: CITY_REPLAY_AGENT, name: "Replay Agent", duty: "Recording transcription & alignment", status: "active", revision: 1 },
    { id: CITY_RECAP_AGENT, name: "Recap Agent", duty: "Event recap articles & group coordination", status: "active", revision: 1 },
    { id: CITY_FEED_AGENT, name: "Feed Agent", duty: "City feed highlights", status: "active", revision: 1 },
  ];

  const loadList = (): CityAgentEntry[] => {
    const row = db.prepare("SELECT state FROM pol_agent_rosters WHERE city = ? AND owner_did = ?").get(city, city) as
      | { state: string }
      | undefined;
    if (!row?.state) return [...builtIns];
    try {
      const parsed = JSON.parse(row.state);
      if (Array.isArray(parsed)) return parsed as CityAgentEntry[];
    } catch {}
    return [...builtIns];
  };

  const saveList = (entries: readonly CityAgentEntry[]): void => {
    const rev = randomUUID().replace(/-/g, "");
    db.prepare(
      `INSERT INTO pol_agent_rosters (city, owner_did, revision, state)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(city, owner_did) DO UPDATE SET revision = excluded.revision, state = excluded.state`,
    ).run(city, city, rev, JSON.stringify(entries));
  };

  const existingRow = db.prepare("SELECT 1 FROM pol_agent_rosters WHERE city = ? AND owner_did = ?").get(city, city);
  if (!existingRow) {
    saveList(builtIns);
  }

  return {
    city,
    get: (id) => loadList().find((e) => e.id === id),
    list: () => loadList(),
    initialize: (legacy, extra = []) => {
      const entries = loadList();
      const map = new Map(entries.map((e) => [e.id, e]));
      let dirty = false;
      for (const item of [...extra, ...legacy]) {
        if (item && typeof item === "object" && "id" in item && typeof (item as { id: unknown }).id === "string") {
          const entry = item as CityAgentEntry;
          if (!map.has(entry.id)) {
            map.set(entry.id, entry);
            dirty = true;
          }
        }
      }
      if (dirty) saveList([...map.values()]);
    },
    migrateBuiltIns: (defaults) => {
      const entries = loadList();
      const byId = new Map(entries.map((e) => [e.id, e]));
      if (!byId.has(CITY_REPLAY_AGENT)) {
        byId.set(CITY_REPLAY_AGENT, { id: CITY_REPLAY_AGENT, ...defaults.replay, status: "active", revision: 1 });
      }
      if (!byId.has(CITY_RECAP_AGENT)) {
        byId.set(CITY_RECAP_AGENT, { id: CITY_RECAP_AGENT, ...defaults.recap, status: "active", revision: 1 });
      }
      if (!byId.has(CITY_FEED_AGENT)) {
        byId.set(CITY_FEED_AGENT, { id: CITY_FEED_AGENT, ...defaults.feed, status: "active", revision: 1 });
      }
      saveList([...byId.values()]);
    },
    add: (agent) => {
      const entries = loadList().filter((e) => e.id !== agent.id);
      entries.push({ ...agent, status: "active", revision: 1 });
      saveList(entries);
    },
    update: (id, revision, patch) => {
      const entries = loadList();
      const idx = entries.findIndex((e) => e.id === id);
      const cur = idx >= 0 ? entries[idx] : undefined;
      if (!cur || cur.revision !== revision) throw new Error("City assistant revision mismatch.");
      const next: CityAgentEntry = { ...cur, name: patch.name, duty: patch.duty, revision: revision + 1 };
      entries[idx] = next;
      saveList(entries);
      return next;
    },
    setStatus: (id, revision, status, changed) => {
      const entries = loadList();
      const idx = entries.findIndex((e) => e.id === id);
      const cur = idx >= 0 ? entries[idx] : undefined;
      if (!cur || cur.revision !== revision) throw new Error("City assistant revision mismatch.");
      entries[idx] = { ...cur, status, revision: revision + 1 };
      saveList(entries);
      changed?.();
    },
  };
}

export async function apply(ctx: Context, _config: LiveFields<Config>): Promise<void> {
  const city = operatedCity(ctx, name);
  const storage = ctx.records.storage;
  const pluginTools = new Map<string, RegisteredPluginTool>();

  const demosBlobs = ctx.records.madeBlobs("demos-blobs");
  let demosRef!: DemosServer;
  const polMcp = createPolMcpConnector({
    ctx,
    serviceName: name,
    pluginTools,
    signWithAgentSecret: async (ownerId, botId, bytes) => {
      const id = ensureAgentIdentity(demosRef.engine.vault, ownerId, botId);
      return id.sign(bytes);
    },
    resolveWorkspaceDir: (ownerId, botId) => demosRef.engine.vmPool.botWorkspaceDir(ownerId, botId),
  });

  const demos = await DemosServer.open({
    dataDir: join(storage.root, "demos"),
    mcpServers: [polMcp],
    onDeviceWorkSubmitted: (item, res) =>
      executeApprovedPolDeviceWork({
        ctx,
        serviceName: name,
        pluginTools,
        item,
        approve: res.approve,
        ...(res.signedPayloadJson !== undefined ? { signedPayloadJson: res.signedPayloadJson } : {}),
      }),
  });
  demosRef = demos;

  new AgentToolsService(ctx, pluginTools, city);

  const workReceipts = new Map<string, CityWorkReceipt>();
  const cityWork: CityWorkService = {
    persist: async () => undefined,
    primary: () => "demos",
    primaryBinding: () => ({ bot: "demos", revision: "1" }),
    submit: (input) => {
      const thread = demos.threads.create({
        ownerId: city,
        botId: input.agentId,
        title: input.prompt.slice(0, 64),
        isHome: true,
      });
      const receipt: CityWorkReceipt = {
        requestId: input.requestId,
        agentId: input.agentId,
        job: thread.threadId,
        task: input.requestId,
        city,
        owner: city,
        payer: city,
        bot: input.agentId,
        state: "running",
        text: "",
        spent: 0,
        held: 0,
        pending: 0,
        unresolved: 0,
        attempts: 1,
        tokens: 0,
      };
      workReceipts.set(input.requestId, receipt);
      void demos.threads
        .send({
          ownerId: city,
          askerId: city,
          botId: input.agentId,
          threadId: thread.threadId,
          text: input.prompt,
          requestId: input.requestId,
        })
        .catch((err) => {
          workReceipts.set(input.requestId, {
            ...receipt,
            state: "failed",
            error: err instanceof Error ? err.message : String(err),
          });
        });
      return receipt;
    },
    get: (requestId) => workReceipts.get(requestId),
    stop: (requestId) => {
      const cur = workReceipts.get(requestId);
      if (!cur) return undefined;
      void demos.threads.stop({ threadId: cur.job });
      const stopped: CityWorkReceipt = { ...cur, state: "stopped" };
      workReceipts.set(requestId, stopped);
      return stopped;
    },
  };

  const cityRoster = createSqliteCityRoster(demos.engine.db, city);
  new AgentHostService(ctx, cityWork, cityRoster);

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

  const checkWho = (did: string | undefined, who: Who): boolean => did !== undefined && isWho(ctx, city, did, who);
  const isMember = (did: string | undefined): boolean => checkWho(did, "resident") || checkWho(did, "coordinator");
  const isCoord = (did: string | undefined): boolean => checkWho(did, "coordinator");

  const fallbackNonces = new NonceStore();
  const resolveHttpCaller = async (req: Request): Promise<string | undefined> => {
    const keyResolver = ctx.records.keys;
    if (!keyResolver) return undefined;
    const authHeader = req.headers.get("authorization");
    if (!authHeader) return undefined;
    try {
      const statement = readAuthorization(authHeader);
      if (!statement || statement.cap !== undefined) return undefined;
      const httpSvc = ctx.get("http");
      const checked = await checkStatement(statement, {
        origins: [originOf(req.url), ...(httpSvc?.origins ?? [])],
        isCurrentKey: (by, pub) => keyResolver.isCurrentKey(by, pub),
        nonces: ctx.records.nonces ?? fallbackNonces,
        ...(ctx.records.dev ? { dev: true } : {}),
      });
      if (!checked.ok || !isMember(checked.by)) return undefined;
      return checked.by;
    } catch {
      return undefined;
    }
  };

  const httpHandler = createDemosHttpHandler(demos, resolveHttpCaller);
  ctx.inject(["http"], (httpCtx) => {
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
    if (requested === city && isCoord(asker)) return city;
    throw new SvcFailure("deny", "Cannot modify another member's bot.");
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

  const envKey =
    process.env.DEEPSEEK_API_KEY ||
    process.env.ANTHROPIC_API_KEY ||
    process.env.OPENAI_API_KEY ||
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.OPENROUTER_API_KEY ||
    process.env.XAI_API_KEY;
  const keys = new KeyState(envKey, () => storage.now());
  if (envKey) keys.worked();
  const keyStore = ctx.records.cityKeys(city);
  const demosKeyCalls = keyCalls({
    service: "demos",
    keys,
    store: keyStore,
    provider: demos.engine.activeModelInfo().model.provider,
    model: () => demos.engine.activeModelInfo().model.modelId,
    is: checkWho,
  });
  const agentKeyCalls = keyCalls({
    service: "agent",
    keys,
    store: keyStore,
    provider: demos.engine.activeModelInfo().model.provider,
    model: () => demos.engine.activeModelInfo().model.modelId,
    is: checkWho,
  });

  const demosProvider = provider(demosDescription, {
    ...demosKeyCalls,
    async "threads-list"(args, c) {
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
      const asker = requireCaller(c);
      const view = await getThreadOrNone(args.threadId, args.limit !== undefined ? Number(args.limit) : undefined);
      if (view.thread.ownerId !== asker && view.thread.ownerId !== city) {
        throw new SvcFailure("deny");
      }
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
      const asker = requireCaller(c);
      const view = await demos.threads.get({ threadId: args.threadId, limit: 1 });
      if (view.thread.ownerId !== asker && !(view.thread.ownerId === city && isCoord(asker))) {
        throw new SvcFailure("deny");
      }
      return demos.threads.stop({ threadId: args.threadId });
    },
    async "threads-answer"(args, c) {
      const asker = requireCaller(c);
      const view = await demos.threads.get({ threadId: args.threadId, limit: 1 });
      if (view.thread.ownerId !== asker && !(view.thread.ownerId === city && isCoord(asker))) {
        throw new SvcFailure("deny");
      }
      return demos.threads.answer({
        threadId: args.threadId,
        questionId: args.questionId,
        answer: args.answer,
      });
    },
    async "threads-subscribe"(args, c) {
      const asker = requireCaller(c);
      const sub = await demos.threads.subscribe({
        threadId: args.threadId,
        ...(args.afterSeq !== undefined ? { afterSeq: Number(args.afterSeq) } : {}),
      });
      const base = demos.engine.collab.getThread(args.threadId);
      if (base && base.ownerId !== asker && base.ownerId !== city) throw new SvcFailure("deny");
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
      const ownerId = resolveReadOwner(c, args.owner);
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
      const asker = requireCaller(c);
      const meta = demos.engine.artifactsAndQuestions.getArtifact(args.artifactId);
      if (!meta) throw new SvcFailure("none", `Artifact ${args.artifactId} not found.`);
      if (meta.ownerId !== asker && meta.ownerId !== city) throw new SvcFailure("deny");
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
      const asker = requireCaller(c);
      const meta = demos.engine.artifactsAndQuestions.getArtifact(args.artifactId);
      if (!meta) throw new SvcFailure("none", `Artifact ${args.artifactId} not found.`);
      if (meta.ownerId !== asker && meta.ownerId !== city) throw new SvcFailure("deny");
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
      const existing = args.id ? demos.engine.routines.getRoutine(args.id) : undefined;
      const ownerId = resolveWriteOwner(c, existing ? existing.ownerId : args.owner);
      if (args.owner && existing && args.owner !== existing.ownerId) {
        throw new SvcFailure("deny", "Cannot transfer routine ownership.");
      }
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
      const asker = requireCaller(c);
      const existing = demos.engine.toolGate.getDeviceWork(args.workId);
      if (!existing) throw new SvcFailure("none", `DeviceWork ${args.workId} not found.`);
      if (existing.ownerId !== asker && !(existing.ownerId === city && isCoord(asker))) {
        throw new SvcFailure("deny");
      }
      const w = await demos.devices.submit({
        workId: args.workId,
        approve: args.approve,
        ...(args.signedPayloadJson !== undefined ? { signedPayloadJson: args.signedPayloadJson } : {}),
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
  });

  ensureHostRosterTables(demos.engine.db);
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

  const viewRevisionTracker = new Map<string, { sig: string; rev: number }>();
  const nextViewRevision = (job: string, sig: string, minFloor: number): number => {
    const prev = viewRevisionTracker.get(job);
    if (prev && prev.sig === sig) return Math.max(prev.rev, minFloor);
    const rev = Math.max((prev?.rev ?? 0) + 1, minFloor);
    viewRevisionTracker.set(job, { sig, rev });
    return rev;
  };

  const buildAgentViewSnapshot = async (job: string, limit: number, asker: string, isStreamFrame: boolean) => {
    const view = await getThreadOrNone(job, limit);
    if (view.thread.ownerId !== asker && view.thread.ownerId !== city) throw new SvcFailure("deny");
    const [pendingDevice, pendingQuestion, runSnap] = await Promise.all([
      Promise.resolve(demos.devices.pending({ ownerId: view.thread.ownerId, threadId: job })[0]),
      Promise.resolve(demos.engine.artifactsAndQuestions.listPendingQuestions(job)[0]),
      demos.engine.inspectThreadRun(job, limit),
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

    const entries =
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

    const lastAssistant = [...entries].reverse().find((e) => e.kind === "assistant");
    const st = toAgentJobState(view.thread.state, pendingDevice !== undefined);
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
      pendingDevice?.workId ?? "",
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
        steps: entries.filter((e) => e.kind === "tool_call").length,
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
      hasMoreBefore: runSnap.hasMoreBefore,
      ...(livePayload ? { live: livePayload } : {}),
      ...(pendingDevice
        ? {
            pending: {
              callId: pendingDevice.workId,
              tool: `${pendingDevice.connector}/${pendingDevice.action}`,
              input: pendingDevice.payloadJson,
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

  const agentBridgeProvider = provider(
    agentDescription,
    {
      ...agentKeyCalls,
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
        const botId = args.bot?.trim() || "demos";
        const reqId = args.requestId ?? args.id;
        const thread =
          args.continueBot !== false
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
        return buildAgentViewSnapshot(args.job, Number(args.limit ?? 100), requireCaller(c), false);
      },
      async entries(args, c) {
        const asker = requireCaller(c);
        const limit = Number(args.limit ?? 100);
        const view = await getThreadOrNone(args.job, limit);
        if (view.thread.ownerId !== asker && view.thread.ownerId !== city) throw new SvcFailure("deny");
        const runSnap = await demos.engine.inspectThreadRun(args.job, limit);
        const artifacts = demos.artifacts.list({ ownerId: view.thread.ownerId, threadId: args.job });
        const compiled = compileThreadDeliverables({
          artifacts,
          readBytes: (artifactId) => demos.engine.artifactsAndQuestions.readArtifactBytes(artifactId)?.bytes,
          workspaceDir: demos.engine.vmPool.botWorkspaceDir(view.thread.ownerId, view.thread.botId),
          blobsStore: demosBlobs,
          hostBlobSize: (cid) =>
            statSync(join(storage.root, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString()), { throwIfNoEntry: false })?.size,
        });
        const entries =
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
        return {
          job: args.job,
          entries,
          hasMoreBefore: runSnap.hasMoreBefore,
          hasMoreAfter: false,
        };
      },
      async approve(args, c) {
        const asker = requireCaller(c);
        const targetView = await getThreadOrNone(args.job, 1);
        if (targetView.thread.ownerId !== asker && !(targetView.thread.ownerId === city && isCoord(asker))) {
          throw new SvcFailure("deny");
        }
        if (args.callId.startsWith("q_")) {
          let resolvedAnswer = args.input ?? (args.allow ? "yes" : "no");
          if (args.input?.trim().startsWith("{")) {
            try {
              const parsed = JSON.parse(args.input) as { answer?: unknown };
              if (typeof parsed.answer === "string") resolvedAnswer = parsed.answer;
            } catch {}
          }
          const res = await demos.threads.answer({
            threadId: args.job,
            questionId: args.callId,
            answer: resolvedAnswer,
          });
          const st = toAgentJobState(res.state, false);
          if (args.requestId) receipts.set(args.requestId, { operation: "approve", job: args.job, state: st, createdAt: Date.now() });
          return { job: args.job, state: st };
        }
        const existingWork = demos.engine.toolGate.getDeviceWork(args.callId);
        if (!existingWork) throw new SvcFailure("none", `DeviceWork ${args.callId} not found.`);
        if (existingWork.ownerId !== asker && !(existingWork.ownerId === city && isCoord(asker))) {
          throw new SvcFailure("deny");
        }
        await demos.devices.submit({
          workId: args.callId,
          approve: args.allow,
          ...(args.input !== undefined && args.input !== "" ? { signedPayloadJson: args.input } : {}),
        });
        const view = await demos.threads.get({ threadId: args.job, limit: 1 });
        const st = toAgentJobState(view.thread.state, false);
        if (args.requestId) receipts.set(args.requestId, { operation: "approve", job: args.job, state: st, createdAt: Date.now() });
        return { job: args.job, state: st };
      },
      async say(args, c) {
        const asker = requireCaller(c);
        const view = await getThreadOrNone(args.job, 1);
        if (view.thread.ownerId !== asker && !(view.thread.ownerId === city && isCoord(asker))) {
          throw new SvcFailure("deny");
        }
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
        const asker = requireCaller(c);
        const view = await getThreadOrNone(args.job, 1);
        if (view.thread.ownerId !== asker && !(view.thread.ownerId === city && isCoord(asker))) {
          throw new SvcFailure("deny");
        }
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
      async receipt(args) {
        const hit = receipts.get(args.requestId);
        if (hit) {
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
        if (!dbHit) return { found: false };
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
        const ownerId = args.cityBot ? city : requireCaller(c);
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
        const existing = args.id ? demos.engine.routines.getRoutine(args.id) : undefined;
        const ownerId = resolveWriteOwner(c, existing ? existing.ownerId : args.owner);
        if (args.owner && existing && args.owner !== existing.ownerId) {
          throw new SvcFailure("deny", "Cannot transfer routine ownership.");
        }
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
        const ownerId = args.cityBot ? city : requireCaller(c);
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
        const row = demos.engine.db
          .prepare("SELECT revision, state FROM pol_agent_rosters WHERE city = ? AND owner_did = ?")
          .get(city, asker) as { revision: string; state: string } | undefined;
        return row
          ? { revision: String(row.revision), state: String(row.state), conflict: false }
          : { revision: "", state: "", conflict: false };
      },
      async "roster-save"(args, c) {
        const asker = requireCaller(c);
        const cur = demos.engine.db
          .prepare("SELECT revision, state FROM pol_agent_rosters WHERE city = ? AND owner_did = ?")
          .get(city, asker) as { revision: string; state: string } | undefined;
        const currentRev = cur ? String(cur.revision) : "";
        if (currentRev && args.base !== currentRev) {
          return { revision: currentRev, state: String(cur?.state ?? ""), conflict: true };
        }
        const nextRev = randomUUID().replace(/-/g, "");
        demos.engine.db
          .prepare(
            `INSERT INTO pol_agent_rosters (city, owner_did, revision, state)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(city, owner_did) DO UPDATE SET revision = excluded.revision, state = excluded.state`,
          )
          .run(city, asker, nextRev, args.state);
        return { revision: nextRev, state: args.state, conflict: false };
      },
      async "study-read"(args, c) {
        const asker = requireCaller(c);
        const cur = demos.engine.db
          .prepare("SELECT revision, state FROM pol_agent_studies WHERE city = ? AND owner_did = ? AND bot_id = ?")
          .get(city, asker, args.bot) as { revision: string; state: string } | undefined;
        return {
          revision: cur ? String(cur.revision) : "",
          state: cur ? String(cur.state) : "",
          learned: "[]",
          pending: false,
          conflict: false,
        };
      },
      async "study-save"(args, c) {
        const asker = requireCaller(c);
        const cur = demos.engine.db
          .prepare("SELECT revision, state FROM pol_agent_studies WHERE city = ? AND owner_did = ? AND bot_id = ?")
          .get(city, asker, args.bot) as { revision: string; state: string } | undefined;
        const currentRev = cur ? String(cur.revision) : "";
        if (currentRev && args.base !== currentRev) {
          return { revision: currentRev, state: String(cur?.state ?? ""), learned: "[]", pending: false, conflict: true };
        }
        const nextRev = randomUUID().replace(/-/g, "");
        demos.engine.db
          .prepare(
            `INSERT INTO pol_agent_studies (city, owner_did, bot_id, revision, state)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(city, owner_did, bot_id) DO UPDATE SET revision = excluded.revision, state = excluded.state`,
          )
          .run(city, asker, args.bot, nextRev, args.state);
        return { revision: nextRev, state: args.state, learned: "[]", pending: false, conflict: false };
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
        const asker = requireCaller(c);
        const limit = Number(args.limit ?? 100);
        while (!signal.aborted) {
          const snap = await buildAgentViewSnapshot(args.job, limit, asker, true);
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
  ctx.svc.provide(city, agentBridgeProvider);

  ctx.effect(
    () => async () => {
      await demos.close();
    },
    "svc-city-mcp",
  );
}
