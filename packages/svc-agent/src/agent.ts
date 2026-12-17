import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ConfigIssue, field, fields, type Live, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import { agentInputProblem, description, type WorkItemAction, type WorkItemState } from "@pol/contract/svc/agent";
import type { Services, Storage } from "@pol/host";
import type {} from "@pol/host/quota";
import {
  type AiBilling,
  type AiBudget,
  asArray,
  asObject,
  bearerProber,
  CityServiceHub,
  callOpenAiCompatible,
  cityKeys,
  isWho,
  type KeyState,
  type KeyStore,
  keyCalls,
  keyWards,
  type Meter,
  type MeterSpec,
  operatedCity,
  type Prober,
  type Provider,
  parseDeepSeekBalance,
  probeMsField,
  provider,
  runChatAdapter,
  SvcFailure,
  type Who,
  ward,
  watchKey,
  whoField,
} from "@pol/svc-kit";
import { CAP_GRANT_TYPE, Cid, RAW, toHex, type ValueMap } from "@pol/zu";
import { type Context, createVolatile, Service, updateVolatile } from "cordis";
import { AgentDb, agentSqlitePath, type RoutineRow, type WorkItemRow } from "./agent-db.ts";
import { AssistantCalls, CITY_ASSISTANT_BOT, SELF_ASSISTANT_BOT } from "./assistant-calls.ts";
import { type CheckpointStore, LocalDiskCheckpointStore } from "./checkpoints.ts";
import { CityMemorySlot, isCityMemoryKind } from "./city-memory.ts";
import {
  buildArchivePublishRecord,
  buildNoticePublishRecord,
  type CityRecordSigner,
  cityPassRecordKey,
  generateCityAgentKey,
  normalizeCityPassBotId,
  validateCityPassCan,
  verifyLiveCityPass,
} from "./city-pass.ts";
import { CodeModeTools } from "./code-mode.ts";
import { HostAttachmentStore, type TranscribeAudioFn } from "./deck-audio.ts";
import { isArticleOpening } from "./editorial-preferences.ts";
import { AiSdkEngine } from "./engine.ts";
import { describeStop, serviceInterruption } from "./interruption.ts";
import { chargeSandbox, LazySandbox } from "./lazy-sandbox.ts";
import { ManuscriptWriterScheduler } from "./manuscript-writer.ts";
import type { MemoryMutationResult, MemoryScope, ToolPolicyBridge } from "./modules.ts";
import { type AgentChatRequest, type AgentCompleter, agentBilling } from "./pi-models.ts";
import { type AgentToolRegistration, PluginAgentTool } from "./plugin-tools.ts";
import { previewCodex } from "./preview-codex.ts";
import { CITY_ROUTINE_BOT, ProactiveEngine, type WebhookSettings, WorkItemTools } from "./proactive.ts";
import { recapStillPublic } from "./recap-sources.ts";
import { requirePersonalBotOwner } from "./roles.ts";
import { rosterScope } from "./roster.ts";
import { parseRoutineSchedule, RoutineScheduler, validateRoutineTimezone } from "./routines.ts";
import { AgentRunner, type StartAttachmentInput } from "./runner.ts";
import {
  DEFAULT_EXE_POOL,
  type ExeDevSandboxOptions,
  type ExeEgressPolicy,
  exeDevSandbox,
  type IronProxyConfig,
  MAX_EXE_POOL_SESSIONS,
  parseProxyTokens,
  type SandboxBackend,
} from "./sandbox.ts";
import { DEFAULT_SANDBOX_EGRESS, normalizeEgressAllowlist } from "./sandbox-egress.ts";
import { ASSISTANT_SKILLS, type AssistantSkill, systemPrompt } from "./soul.ts";
import { type AgentMemoryRow, type AgentRoutineRow, AgentStore, agentDbPath } from "./store.ts";
import { studyScope } from "./study.ts";
import { SubagentTools } from "./subagents.ts";
import {
  createBuiltinTools,
  type IllustrationPicture,
  type IllustrationRequest,
  type KeptBlobRef,
  type ReadWebPageFn,
  type SearchWebFn,
  type ServiceCallSummary,
  type ServiceSummary,
  ToolRegistry,
} from "./tools.ts";
import { ToolsPolicy } from "./tools-policy.ts";
import { taskProject } from "./turn-context.ts";
import { WorkspaceTransferServer } from "./workspace-transfer.ts";

declare module "cordis" {
  interface Context {
    agent: AgentHostService;
    tools: AgentToolsService;
  }
}

export const name = "agent";
export const inject = ["svc", "cities", "records", "quota"];

const EGRESS_VALUES: readonly ExeEgressPolicy[] = ["integrations", "none", "all"];
const AGENT_BLOB_SWEEP_MS = 3_600_000;
const PERSONAL_JOB_SWEEP_MS = 3_600_000;
const AGENT_BLOB_KEEP_MS = 7 * 86_400_000;

function isExeEgressPolicy(value: unknown): value is ExeEgressPolicy {
  return value === "integrations" || value === "none" || value === "all";
}

function egressField(): (value: unknown) => ExeEgressPolicy {
  return (value: unknown) => {
    if (isExeEgressPolicy(value)) return value;
    throw new ConfigIssue(`sandboxEgress must be one of ${EGRESS_VALUES.join(", ")}`);
  };
}

const QUIET_RANGE = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;

function quietRangeField(): (value: unknown) => string {
  return (value: unknown) => {
    if (value === undefined || value === "") return "";
    if (typeof value === "string" && QUIET_RANGE.test(value)) return value;
    throw new ConfigIssue("notifyQuietHours must look like 22:00-08:00, or be empty");
  };
}

function webhookField(): (value: unknown) => string {
  return (value: unknown) => {
    if (value === undefined || value === "") return "";
    if (typeof value === "string" && /^https:\/\/[^\s]+$/.test(value)) return value;
    throw new ConfigIssue("notifyWebhook must be an https URL, or be empty");
  };
}

export interface Config {
  readonly base: string;
  readonly keyEnv: string;
  readonly exeBase: string;
  readonly exeTokenEnv: string;
  readonly exeImage: string;
  readonly exeBaseVm: string;
  readonly ironProxyUrl: string;
  readonly ironProxyCaFile: string;
  readonly ironProxyTokensEnv: string;
  readonly enabled: Volatile<boolean>;
  readonly who: Volatile<Who>;
  readonly model: Volatile<string>;
  readonly defaultSlot: Volatile<string>;
  readonly tokensPerDay: Volatile<number>;
  readonly cityTokensPerDay: Volatile<number>;
  readonly microsPerMillionTokens: Volatile<number>;
  readonly running: Volatile<number>;
  readonly maxPerPerson: Volatile<number>;
  readonly maxSteps: Volatile<number>;
  readonly maxTokensPerJob: Volatile<number>;
  readonly defaultStepTokens: Volatile<number>;
  readonly maxChars: Volatile<number>;
  readonly wallTimeMs: Volatile<number>;
  readonly timeoutMs: Volatile<number>;
  readonly imageTimeoutMs: Volatile<number>;
  readonly probeMs: Volatile<number>;
  readonly sandboxEgress: Volatile<ExeEgressPolicy | undefined>;
  readonly sandboxTimeoutMs: Volatile<number>;
  readonly sandboxPauseTtlMs: Volatile<number>;
  readonly sandboxIdleTtlMs: Volatile<number>;
  readonly sandboxMaxSessions: Volatile<number>;
  readonly sandboxWarmStandby: Volatile<number>;
  readonly sandboxMicrosPerSecond: Volatile<number>;
  readonly exeIntegrations: Volatile<string>;
  readonly notifyWebhook: Volatile<string>;
  readonly notifyQuietHours: Volatile<string>;
  readonly notifyTimezone: Volatile<string>;
  readonly codeMode: Volatile<boolean>;
  readonly codeModeTimeoutMs: Volatile<number>;
  readonly subagents: Volatile<boolean>;
}

export const Config = fields<Config>({
  base: field.string("https://api.deepseek.com"),
  keyEnv: field.string("DEEPSEEK_API_KEY"),
  exeBase: field.string("https://exe.dev"),
  exeTokenEnv: field.string("EXE_TOKEN"),
  exeImage: field.string("exeuntu"),
  exeBaseVm: field.string("pol-agent-base"),
  ironProxyUrl: field.string(""),
  ironProxyCaFile: field.string(""),
  ironProxyTokensEnv: field.string("POL_IRON_PROXY_TOKENS"),
  enabled: field.volatile(field.boolean(true)),
  who: field.volatile(whoField("resident")),
  model: field.volatile(field.string("deepseek-flash")),
  defaultSlot: field.volatile(field.string("main")),
  tokensPerDay: field.volatile(field.integer(0, 1_000_000_000, 1_000_000)),
  cityTokensPerDay: field.volatile(field.integer(0, 10_000_000_000, 10_000_000)),
  microsPerMillionTokens: field.volatile(field.integer(0, 1_000_000_000, 420_000)),
  running: field.volatile(field.integer(1, MAX_EXE_POOL_SESSIONS, 8)),
  maxPerPerson: field.volatile(field.integer(1, MAX_EXE_POOL_SESSIONS, 4)),
  maxSteps: field.volatile(field.integer(1, 100, 36)),
  maxTokensPerJob: field.volatile(field.integer(0, 2_000_000, 0)),
  defaultStepTokens: field.volatile(field.integer(256, 64_000, 8_000)),
  maxChars: field.volatile(field.integer(2_000, 10_000_000, 160_000)),
  wallTimeMs: field.volatile(field.integer(5_000, 3_600_000, 600_000)),
  timeoutMs: field.volatile(field.integer(1_000, 600_000, 60_000)),
  imageTimeoutMs: field.volatile(field.integer(1_000, 1_800_000, 120_000)),
  probeMs: field.volatile(probeMsField()),
  sandboxEgress: field.volatile(field.optional(egressField())),
  sandboxTimeoutMs: field.volatile(field.integer(1_000, 600_000, 120_000)),
  sandboxPauseTtlMs: field.volatile(field.integer(1_000, 3_600_000, 60_000)),
  sandboxIdleTtlMs: field.volatile(field.integer(5_000, 7_200_000, 1_800_000)),
  sandboxMaxSessions: field.volatile(field.integer(1, MAX_EXE_POOL_SESSIONS, MAX_EXE_POOL_SESSIONS)),
  sandboxWarmStandby: field.volatile(field.integer(0, 32, 1)),
  sandboxMicrosPerSecond: field.volatile(field.integer(0, 1_000_000, 30)),
  exeIntegrations: field.volatile(field.string("")),
  notifyWebhook: field.volatile(webhookField()),
  notifyQuietHours: field.volatile(quietRangeField()),
  notifyTimezone: field.volatile(field.string("UTC")),
  codeMode: field.volatile(field.boolean(false)),
  codeModeTimeoutMs: field.volatile(field.integer(100, 30_000, 5_000)),
  subagents: field.volatile(field.boolean(false)),
});

export function openAiCompleter(base: string, model: Live<string>, timeoutMs: Live<number>, fetcher: typeof fetch = fetch): AgentCompleter {
  const providerName = "DeepSeek";
  return {
    provider: providerName,
    metersAttempts: true,
    get model() {
      return readLive(model);
    },
    async chat(req, key, opts) {
      const currentModel = readLive(model);
      const baseMs = readLive(timeoutMs);
      const effectiveTimeoutMs = req.timeoutMs && req.timeoutMs > 0 ? Math.max(baseMs, req.timeoutMs) : baseMs;
      const onDelta = opts?.onDelta ?? req.onDelta;
      const answer = await callOpenAiCompatible({
        providerLabel: providerName,
        baseUrl: base,
        model: currentModel,
        key,
        req: {
          ...(opts?.billing ? { billing: opts.billing } : {}),
          messages: req.messages,
          slot: req.slot,
          maxTokens: req.maxTokens,
          think: req.think,
          ...(req.tools && req.tools.length > 0 ? { tools: req.tools } : {}),
          ...(req.user ? { user: req.user } : {}),
          ...(onDelta ? { onDelta } : {}),
        },
        timeoutMs: effectiveTimeoutMs,
        fetcher,
      });
      return {
        text: answer.text,
        ...(answer.calls && answer.calls.length > 0 ? { calls: answer.calls } : {}),
        model: answer.model,
        tokens: answer.tokens,
        ...(answer.usage ? { usage: answer.usage } : {}),
        cut: answer.cut,
      };
    },
  };
}

export function agentKeyProber(base: string, fetcher: typeof fetch = fetch): Prober {
  return bearerProber("DeepSeek", `${base.replace(/\/+$/, "")}/user/balance`, fetcher, parseDeepSeekBalance);
}

export function agentMeter(config: LiveFields<Config>): MeterSpec {
  return {
    service: name,
    id: "tokens",
    label: "Cloud agent",
    unit: "tokens",
    window: "day",
    perPerson: config.tokensPerDay,
    perCity: config.cityTokensPerDay,
    costMicrosPerUnit: () => readLive(config.microsPerMillionTokens) / 1_000_000,
  };
}

export function resolveExeSandboxPool(root: string): string {
  try {
    return readFileSync(join(root, "exe-agent.pool"), "utf8").trim();
  } catch (err) {
    if (asObject(err)?.code === "ENOENT") return DEFAULT_EXE_POOL;
    throw new Error("Could not read the exe.dev shared pool setting.");
  }
}

export function resolveExeSandboxToken(config: Pick<Config, "exeTokenEnv">, root?: string, city?: string): string | undefined {
  const envVal = config.exeTokenEnv ? process.env[config.exeTokenEnv]?.trim() : undefined;
  if (envVal && envVal.length > 0) return envVal;
  if (root && city) {
    const cityVal = cityKeys(root, city).read("exe")?.trim();
    if (cityVal && cityVal.length > 0) return cityVal;
  }
  if (root) {
    const tokenFile = join(root, "exe-agent.token");
    if (existsSync(tokenFile)) {
      try {
        const diskVal = readFileSync(tokenFile, "utf8").trim();
        if (diskVal.length > 0) return diskVal;
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

function parseInputAttachments(raw: unknown): readonly StartAttachmentInput[] | undefined {
  const arr = asArray(raw);
  if (!arr || arr.length === 0) return undefined;
  const out: StartAttachmentInput[] = [];
  for (const item of arr) {
    const obj = asObject(item);
    if (!obj || typeof obj.name !== "string" || typeof obj.mime !== "string") continue;
    out.push({
      name: obj.name,
      mime: obj.mime,
      ...(typeof obj.text === "string" ? { text: obj.text } : {}),
      ...(typeof obj.base64 === "string" ? { base64: obj.base64 } : {}),
      ...(typeof obj.cid === "string" ? { cid: obj.cid } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

export interface AgentProviderOptions {
  readonly config: LiveFields<Config>;
  readonly city: string;
  readonly store: AgentStore;
  readonly agentDb?: AgentDb;
  readonly agentTools?: ToolPolicyBridge;
  readonly sandboxPool?: LazySandbox;
  readonly cityMemory?: CityMemorySlot;
  readonly assistantSkills?: () => readonly AssistantSkill[];
  readonly storage?: Storage;
  readonly checkpoints?: CheckpointStore;
  readonly closeSandboxOnDone?: boolean;
  readonly tools: ToolRegistry;
  readonly keys: KeyState;
  readonly completer: AgentCompleter;
  readonly hub?: CityServiceHub;
  readonly meter: Meter;
  readonly ledger?: AiBudget | undefined;
  readonly getSandbox: () => SandboxBackend | undefined;
  readonly gate?: WorkspaceTransferServer;
  readonly getPublicGateUrl?: () => string | undefined;
  readonly getCitySite?: () => string | undefined;
  readonly citySigner?: CityRecordSigner;
  readonly keepBlob?: (bytes: Uint8Array, mime: string) => Promise<KeptBlobRef> | KeptBlobRef;
  readonly drawIllustration?: (req: IllustrationRequest) => Promise<IllustrationPicture>;
  readonly attachments?: HostAttachmentStore;
  readonly transcribeAudio?: TranscribeAudioFn;
  readonly readWebPage?: ReadWebPageFn;
  readonly searchWeb?: SearchWebFn;
  readonly onJobClosed?: (jobId: string) => void;
  readonly onStudyError?: () => void;
  readonly is: (asker: string | undefined, who: Who) => boolean;
  readonly storeKey?: KeyStore;
  readonly probe?: () => Promise<void>;
  readonly noted?: (by: string, on: boolean) => void;
  readonly postNotice?: (
    url: string,
    body: { readonly title: string; readonly summary: string; readonly link: string },
  ) => Promise<boolean>;
  readonly now?: () => number;
}

function formatRoutineForRpc(r: AgentRoutineRow) {
  return {
    id: r.id,
    bot: r.bot,
    owner: r.owner,
    role: r.role,
    name: r.name,
    prompt: r.prompt,
    enabled: r.enabled,
    triggerKind: r.triggerKind,
    ...(r.schedule !== undefined ? { schedule: r.schedule } : {}),
    ...(r.timezone !== undefined ? { timezone: r.timezone } : {}),
    ...(r.eventType !== undefined ? { eventType: r.eventType } : {}),
    ...(r.plugins !== undefined ? { plugins: [...r.plugins] } : {}),
    ...(r.lastRunAt !== undefined ? { lastRunAt: r.lastRunAt } : {}),
    ...(r.lastStatus !== undefined ? { lastStatus: r.lastStatus } : {}),
    ...(r.lastJob !== undefined ? { lastJob: r.lastJob } : {}),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function publicMemory(m: AgentMemoryRow) {
  return {
    id: m.id,
    bot: m.bot,
    topic: m.topic,
    text: m.text,
    ...(m.origin && { origin: m.origin }),
    ...(m.kind && { kind: m.kind }),
    tainted: false,
    updatedAt: m.updatedAt,
  };
}

function publicCityMemory(m: {
  readonly id: string;
  readonly kind: string;
  readonly text: string;
  readonly sourceRef: string;
  readonly confirmedBy?: string;
  readonly version: number;
  readonly updatedAt: number;
}) {
  return {
    id: m.id,
    bot: CITY_ASSISTANT_BOT,
    topic: m.kind,
    text: m.text,
    origin: m.sourceRef.startsWith("job:") ? "agent" : "owner",
    kind: m.kind,
    sourceRef: m.sourceRef,
    ...(m.confirmedBy !== undefined ? { confirmedBy: m.confirmedBy } : {}),
    version: m.version,
    tainted: false,
    updatedAt: m.updatedAt,
  };
}

function publicItem(city: string, item: WorkItemRow) {
  return {
    id: item.id,
    scope: item.ownerDid === city ? "city" : "self",
    kind: item.kind,
    title: item.title,
    about: item.aboutJson,
    state: item.state,
    ...(item.assigneeDid !== undefined ? { assignee: item.assigneeDid } : {}),
    ...(item.jobId !== undefined ? { job: item.jobId } : {}),
    outputs: item.outputsJson,
    ...(item.remindAt !== undefined ? { remindAt: item.remindAt } : {}),
    version: item.version,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

function publicCityRoutine(city: string, r: RoutineRow) {
  return {
    id: r.id,
    bot: CITY_ASSISTANT_BOT,
    owner: city,
    role: "general",
    name: r.name,
    prompt: r.prompt,
    enabled: r.enabled,
    triggerKind: "schedule",
    schedule: r.schedule,
    timezone: r.timezone,
    ...(r.lastRunAt !== undefined ? { lastRunAt: r.lastRunAt } : {}),
    ...(r.lastStatus !== undefined ? { lastStatus: r.lastStatus } : {}),
    ...(r.lastJob !== undefined ? { lastJob: r.lastJob } : {}),
    creatorDid: r.creatorDid,
    ...(r.lastCheckStatus !== undefined ? { lastCheckStatus: r.lastCheckStatus } : {}),
    ...(r.quietHours ? { quietHours: { ...r.quietHours } } : {}),
    notifyChannel: r.notifyChannel,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function webhookSettings(config: LiveFields<Config>): WebhookSettings | undefined {
  const url = readLive(config.notifyWebhook);
  if (!url) return undefined;
  const range = QUIET_RANGE.exec(readLive(config.notifyQuietHours));
  return {
    url,
    timezone: readLive(config.notifyTimezone) || "UTC",
    ...(range ? { quietHours: { start: `${range[1]}:${range[2]}`, end: `${range[3]}:${range[4]}` } } : {}),
  };
}

export function agentProvider(opts: AgentProviderOptions): {
  readonly provider: Provider;
  readonly runner: AgentRunner;
  readonly gate: WorkspaceTransferServer;
  readonly routines: RoutineScheduler;
  readonly manuscripts: ManuscriptWriterScheduler;
  readonly engine: AiSdkEngine;
  readonly proactive: ProactiveEngine;
  readonly purgeExpired: () => number;
} {
  const readNow = opts.now ?? Date.now;
  const isCoordinator = (did: string): boolean => opts.is(did, "coordinator");
  const agentDb = opts.agentDb ?? new AgentDb(":memory:", readNow);
  const workOwner = (asker: string, scope: string): string => {
    if (scope !== "city") return asker;
    if (!isCoordinator(asker)) throw new SvcFailure("deny", "Only coordinators see the city's shared work.");
    return opts.city;
  };

  const gate =
    opts.gate ??
    new WorkspaceTransferServer({
      ...(opts.storage ? { storage: opts.storage } : {}),
      ...(opts.keepBlob ? { keepBlob: opts.keepBlob } : {}),
    });

  const runner = new AgentRunner({
    city: opts.city,
    store: opts.store,
    ...(opts.storage ? { storage: opts.storage } : {}),
    ...(opts.checkpoints ? { checkpoints: opts.checkpoints } : {}),
    ...(opts.closeSandboxOnDone !== undefined ? { closeSandboxOnDone: opts.closeSandboxOnDone } : {}),
    tools: opts.tools,
    limits: {
      who: opts.config.who,
      enabled: opts.config.enabled,
      defaultSlot: opts.config.defaultSlot,
      running: opts.config.running,
      maxPerPerson: opts.config.maxPerPerson,
      maxSteps: opts.config.maxSteps,
      maxTokensPerJob: opts.config.maxTokensPerJob,
      defaultStepTokens: opts.config.defaultStepTokens,
      maxChars: opts.config.maxChars,
      wallTimeMs: opts.config.wallTimeMs,
      sandboxTimeoutMs: opts.config.sandboxTimeoutMs,
    },
    keys: opts.keys,
    completer: opts.completer,
    ...(opts.hub ? { hub: opts.hub } : {}),
    meter: opts.meter,
    ledger: opts.ledger,
    getSandbox: opts.getSandbox,
    transfers: gate,
    ...(opts.getPublicGateUrl ? { getPublicGateUrl: opts.getPublicGateUrl } : {}),
    ...(opts.getCitySite ? { getCitySite: opts.getCitySite } : {}),
    ...(opts.citySigner ? { citySigner: opts.citySigner } : {}),
    isCoordinator: (asker) => opts.is(asker, "coordinator"),
    is: opts.is,
    ...(opts.keepBlob ? { keepBlob: opts.keepBlob } : {}),
    ...(opts.drawIllustration ? { drawIllustration: opts.drawIllustration } : {}),
    ...(opts.attachments ? { attachments: opts.attachments } : {}),
    ...(opts.transcribeAudio ? { transcribeAudio: opts.transcribeAudio } : {}),
    ...(opts.readWebPage ? { readWebPage: opts.readWebPage } : {}),
    ...(opts.searchWeb ? { searchWeb: opts.searchWeb } : {}),
    ...(opts.onJobClosed ? { onJobClosed: opts.onJobClosed } : {}),
    ...(opts.now ? { now: opts.now } : {}),
  });

  const routines = new RoutineScheduler({
    city: opts.city,
    store: opts.store,
    ...(opts.storage ? { storage: opts.storage } : {}),
    runner,
    isCoordinator,
    now: readNow,
  });
  routines.startTimer();
  const reviews = opts.store.studies.start({ ...opts, now: readNow });
  runner.onDispose(reviews.dispose);
  runner.onDispose(() => routines.dispose());

  const manuscripts = new ManuscriptWriterScheduler({
    city: opts.city,
    store: opts.store,
    ...(opts.storage ? { storage: opts.storage } : {}),
    ...(opts.citySigner ? { citySigner: opts.citySigner } : {}),
    ...(opts.keepBlob ? { keepBlob: opts.keepBlob } : {}),
    hasModelBackend: () => {
      if (!readLive(opts.config.enabled)) return false;
      const routed = opts.hub !== undefined && (opts.hub.aiChain("writing").length > 0 || opts.hub.aiChain("main").length > 0);
      return routed || opts.keys.key !== undefined;
    },
    callModel: async (messages, maxTokens, purpose, task, step) => {
      try {
        opts.meter.check(opts.city, 1);
        opts.ledger?.check(opts.city);
      } catch (err) {
        throw serviceInterruption(err) ?? err;
      }
      const billing = agentBilling(opts, opts.city, purpose, task, step);
      const request: AgentChatRequest = { messages, slot: "writing", maxTokens, think: false, user: opts.city };
      const routedRequest = { ...request, ...(billing ? { billing } : {}) };
      const answer =
        opts.hub && (opts.hub.aiChain("writing").length > 0 || opts.hub.aiChain("main").length > 0)
          ? await opts.hub.chat(routedRequest)
          : await runChatAdapter(opts.completer, routedRequest, (bill) =>
              opts.completer.chat(request, opts.keys.need(opts.completer.provider), bill ? { billing: bill } : {}),
            );
      if (answer.tokens > 0) opts.meter.add(opts.city, answer.tokens, billing ? 0 : undefined);
      return answer;
    },
    is: opts.is,
    now: readNow,
  });
  runner.onDispose(() => manuscripts.dispose());
  const routedMain = () => opts.hub !== undefined && opts.hub.aiChain("main").length > 0;
  const sandboxPool =
    opts.sandboxPool ??
    new LazySandbox({
      backend: opts.getSandbox,
      db: agentDb,
      ...(opts.checkpoints ? { checkpoints: opts.checkpoints } : {}),
      timeoutMs: () => readLive(opts.config.sandboxTimeoutMs),
      now: readNow,
    });
  const cityMemory = opts.cityMemory ?? new CityMemorySlot({ db: agentDb });
  let proactive: ProactiveEngine | undefined;
  const engineChat = async (req: AgentChatRequest, billing: AiBilling | undefined) => {
    const routed = { ...req, ...(billing ? { billing } : {}) };
    const answer = routedMain()
      ? await (opts.hub as CityServiceHub).chat(routed)
      : await runChatAdapter(opts.completer, routed, (bill) =>
          opts.completer.chat(req, opts.keys.need(opts.completer.provider), {
            ...(bill ? { billing: bill } : {}),
            ...(req.onDelta ? { onDelta: req.onDelta } : {}),
          }),
        );
    if (answer.tokens > 0) opts.meter.add(req.user, answer.tokens, billing ? 0 : undefined);
    return answer;
  };
  const engineBilling = (payer: string, task: string, step: string) => agentBilling(opts, payer, "chat", task, step);
  const engineAdmit = (payer: string) => {
    try {
      opts.meter.check(payer, 1);
      opts.ledger?.check(payer);
    } catch (err) {
      throw serviceInterruption(err) ?? err;
    }
  };
  const engineTools = opts.agentTools
    ? new WorkItemTools(
        new SubagentTools(
          new CodeModeTools(opts.agentTools, {
            enabled: () => readLive(opts.config.codeMode),
            timeoutMs: () => readLive(opts.config.codeModeTimeoutMs),
          }),
          {
            db: agentDb,
            enabled: () => readLive(opts.config.subagents),
            chat: engineChat,
            billing: engineBilling,
            admit: engineAdmit,
            stepTokens: () => readLive(opts.config.defaultStepTokens),
            now: readNow,
          },
        ),
        agentDb,
        () => proactive,
      )
    : undefined;
  const engine = new AiSdkEngine({
    db: agentDb,
    memory: [cityMemory],
    instructions: (ctx) =>
      systemPrompt(ctx, {
        soul: (turn) =>
          opts.store.getBotHead(turn.city, turn.ownerDid, turn.scope === "city" ? CITY_ASSISTANT_BOT : SELF_ASSISTANT_BOT)?.soul,
        skills: opts.assistantSkills ?? (() => ASSISTANT_SKILLS),
      }),
    chat: engineChat,
    billing: engineBilling,
    admit: engineAdmit,
    ...(opts.ledger ? { spentMicros: (payer: string, job: string) => opts.ledger?.reports().taskTotal(payer, job)?.spent } : {}),
    ...(engineTools ? { tools: engineTools } : {}),
    sandbox: sandboxPool,
    vmHeld: (job) => sandboxPool.isHeld(job),
    chargeVm: (payer, job, ms, step) => chargeSandbox(opts.ledger, payer, job, ms, step),
    isCoordinator,
    maxSteps: () => readLive(opts.config.maxSteps),
    stepTokens: () => readLive(opts.config.defaultStepTokens),
    now: readNow,
    onError: (err) => console.error("agent engine:", err),
    onIdle: () => proactive?.poke(),
  });
  const assistant = new AssistantCalls({ city: opts.city, db: agentDb, engine, isCoordinator });
  const cityRoutines = new ProactiveEngine({
    city: opts.city,
    db: agentDb,
    ...(opts.storage ? { storage: opts.storage } : {}),
    is: opts.is,
    now: readNow,
    site: () => opts.getCitySite?.(),
    webhook: () => webhookSettings(opts.config),
    ...(opts.postNotice ? { post: opts.postNotice } : {}),
    startRoutineJob: async (routine, ask) =>
      (
        await engine.start({
          city: opts.city,
          scope: "city",
          ownerDid: opts.city,
          askerDid: routine.creatorDid,
          payerDid: opts.city,
          botId: `${CITY_ROUTINE_BOT}:${routine.id}`,
          ask,
        })
      ).jobId,
    settled: (jobId) => engine.settled(jobId),
    onError: (err) => console.error("agent reminders:", err),
  });
  proactive = cityRoutines;
  runner.onDispose(() => cityRoutines.dispose());
  void engine.recoverOnBoot();
  runner.onDispose(() => engine.dispose());
  if (!opts.agentDb) runner.onDispose(() => agentDb.close());

  const requireAsker = (asker: string | undefined): string => {
    if (!asker) throw new SvcFailure("deny", "agent calls require an authenticated caller");
    return asker;
  };

  const cityMemoryScope = (
    asker: string,
    input: { readonly bot: string; readonly owner?: string | undefined },
    ctx: { readonly holder?: string | undefined; readonly cap?: unknown },
  ) => {
    if (input.bot.trim() !== CITY_ASSISTANT_BOT) return undefined;
    if (input.owner !== undefined && input.owner !== opts.city)
      throw new SvcFailure("bad", "The city assistant's memory belongs to the city.");
    if (ctx.holder !== undefined || ctx.cap !== undefined || !isCoordinator(asker))
      throw new SvcFailure("deny", "Only coordinators can read or change the city's memory.");
    return cityMemory.scopeOf(opts.city);
  };

  const cityRoutineCaller = (asker: string, ctx: { readonly holder?: string | undefined; readonly cap?: unknown }) => {
    if (ctx.holder !== undefined || ctx.cap !== undefined || !isCoordinator(asker))
      throw new SvcFailure("deny", "Only coordinators can set the city's scheduled checks.");
  };

  const saveCityMemory = async (
    scope: MemoryScope,
    asker: string,
    input: {
      readonly id?: string | undefined;
      readonly kind?: string | undefined;
      readonly text: string;
      readonly expectedVersion?: number | bigint | undefined;
      readonly confirmed?: boolean | undefined;
    },
  ) => {
    const kind = input.kind;
    if (kind !== undefined && !isCityMemoryKind(kind)) throw new SvcFailure("bad", "A city memory is a rule, a preference or a fact.");
    const confirmed = input.confirmed === true;
    let result: MemoryMutationResult;
    if (input.id === undefined) {
      if (kind === undefined) throw new SvcFailure("bad", "Choose rule, preference or fact for a city memory.");
      result = await cityMemory.mutate(scope, { op: "add", kind, text: input.text, sourceRef: asker, confirmed }, asker);
    } else {
      if (input.expectedVersion === undefined) throw new SvcFailure("bad", "Pass the expectedVersion you read to change a city memory.");
      const expectedVersion = Number(input.expectedVersion);
      const current = agentDb.getMemory(input.id);
      const unchanged = current !== undefined && current.text === input.text.trim() && (kind === undefined || kind === current.kind);
      result = await cityMemory.mutate(
        scope,
        unchanged && confirmed
          ? { op: "confirm", id: input.id, expectedVersion }
          : { op: "replace", id: input.id, expectedVersion, text: input.text, confirmed, ...(kind !== undefined ? { kind } : {}) },
        asker,
      );
    }
    if (result.ok) {
      const saved = agentDb.getMemory(result.id);
      if (!saved) throw new SvcFailure("none", "No such memory.");
      return publicCityMemory(saved);
    }
    if (result.code === "denied") throw new SvcFailure("bad", result.reason);
    if (result.code !== "budget_exceeded") {
      if (result.code === "conflict") throw new SvcFailure("conflict", "The memory changed since it was read. Read it again.");
      throw new SvcFailure("none", "No such memory.");
    }
    throw new SvcFailure(
      "budget-exceeded",
      [
        `The city's hot memory holds ${result.hotChars} of ${result.limit} characters. Replace or remove one of these first:`,
        ...result.hot.map(
          (entry) => `${entry.id} v${entry.version} [${entry.kind}${entry.confirmed ? "" : ", not confirmed"}] ${entry.text}`,
        ),
      ].join("\n"),
    );
  };

  const baseKeyCalls = keyCalls({
    service: name,
    keys: opts.keys,
    store: opts.storeKey,
    provider: opts.completer.provider,
    model: () => opts.completer.model,
    is: opts.is,
    ...(opts.probe ? { probe: opts.probe } : {}),
    ...(opts.noted ? { noted: opts.noted } : {}),
  });

  const svc = provider(
    description,
    {
      ...baseKeyCalls,
      async state(input, ctx) {
        const direct = await baseKeyCalls.state(input, ctx);
        const preview = previewCodex(opts.getCitySite?.());
        if (preview && preview.owner === ctx.asker && !ctx.holder && !ctx.cap && !runner.cloudComputerProblem()) {
          return { key: "ok" as const, at: Date.now(), probed: 0, from: "host" as const, provider: preview.provider, model: preview.model };
        }
        if (direct.key !== "missing" || !opts.hub) return direct;
        const activeTarget = opts.hub.aiChain("assistant")[0] ?? opts.hub.aiChain("main")[0];
        const fallbackTarget = opts.hub.routes().ai.assistant ?? opts.hub.routes().ai.main;
        const target = activeTarget ?? (opts.hub.hasConfiguredKey(fallbackTarget.provider) ? fallbackTarget : undefined);
        if (!target) return direct;
        if (input.check === true) await opts.hub.probe(target.provider);
        const snap = opts.hub.providerSnapshot(target.provider);
        return {
          key: snap.status,
          at: snap.at,
          from: snap.from,
          probed: 0,
          ...(snap.balance !== undefined ? { balance: snap.balance } : {}),
          ...(snap.currency !== undefined ? { currency: snap.currency } : {}),
          provider: snap.label,
          model: target.model,
        };
      },
      async start(input, ctx) {
        const asker = requireAsker(ctx.asker);
        if (input.scope !== undefined) return assistant.start(input, { asker, delegated: !!(ctx.holder || ctx.cap) });
        const attachments = parseInputAttachments(input.attachments);
        const egress = normalizeEgressAllowlist(input.egress);
        return runner.startChat(asker, {
          ...(input.articleStyles !== undefined ? { articleStyles: input.articleStyles } : {}),
          ...(input.projectContext !== undefined ? { projectContext: input.projectContext } : {}),
          ...(input.id !== undefined ? { id: input.id } : {}),
          ...(input.bot !== undefined ? { bot: input.bot } : {}),
          ...(input.soul !== undefined ? { soul: input.soul } : {}),
          ...(input.continueBot !== undefined ? { continueBot: input.continueBot } : {}),
          ...(input.owner !== undefined ? { owner: input.owner } : {}),
          ...(ctx.holder !== undefined ? { holder: ctx.holder } : {}),
          ...(ctx.cap !== undefined ? { cap: ctx.cap } : {}),
          ...(input.role !== undefined ? { role: input.role } : {}),
          ...(input.profile !== undefined ? { profile: input.profile } : {}),
          ...(input.uses !== undefined ? { uses: input.uses } : {}),
          ...(egress.length > 0 ? { egress } : {}),
          ask: input.ask,
          ...(input.uiLang && { uiLang: input.uiLang }),
          ...(input.plugins !== undefined ? { plugins: input.plugins } : {}),
          ...(input.pluginSchemas !== undefined ? { pluginSchemas: input.pluginSchemas } : {}),
          ...(input.tainted !== undefined ? { tainted: input.tainted } : {}),
          ...(attachments ? { attachments } : {}),
          ...(input.fromJob !== undefined ? { fromJob: input.fromJob } : {}),
          ...(input.fromCheckpoint !== undefined ? { fromCheckpoint: Number(input.fromCheckpoint) } : {}),
          ...(input.slot !== undefined ? { slot: input.slot } : {}),
          ...(input.think !== undefined ? { think: input.think } : {}),
          ...(input.maxSteps !== undefined ? { maxSteps: Number(input.maxSteps) } : {}),
        });
      },
      async get(input, ctx) {
        const asker = requireAsker(ctx.asker);
        if (assistant.owns(input.job)) return assistant.get(input, { asker, delegated: !!(ctx.holder || ctx.cap) });
        const { job, events } = runner.get(asker, input.job, input.after === undefined ? 0 : Number(input.after));
        const direct =
          job.asker === asker && job.holder === undefined && job.cap === undefined && ctx.holder === undefined && ctx.cap === undefined;
        const chat = job.bot && job.owner === asker && events.some((ev) => ev.kind === "user") && !opts.store.hasBackgroundOrigin(job.id);
        const recap = job.deliverables.length ? opts.store.recap(job.id) : undefined;
        const available =
          !recap ||
          ((job.state === "done" || job.state === "stopped" || job.state === "failed") &&
            !!opts.storage &&
            (await recapStillPublic(
              { city: opts.city, storage: opts.storage, now: readNow(), is: opts.is },
              recap,
              job.state === "done" ? "history" : "delivery",
            )));
        const draftText = runner.getLiveDraft(job.id);
        const pollMs = job.state === "running" ? 150 : job.state === "queued" ? 400 : 0;
        const botHead = job.bot !== undefined ? opts.store.getBotHead(opts.city, job.owner, job.bot) : undefined;
        return {
          job: job.id,
          ...taskProject(job.clientId),
          ...(job.bot !== undefined ? { bot: job.bot } : {}),
          owner: job.owner,
          ...(job.holder !== undefined ? { holder: job.holder } : {}),
          ...(job.cap !== undefined ? { cap: job.cap } : {}),
          role: job.role,
          ...(job.profile !== undefined ? { profile: job.profile } : {}),
          state: job.state,
          steps: job.stepsUsed,
          tokens: job.tokensUsed,
          ...(job.model !== undefined ? { model: job.model } : {}),
          ...(job.text !== undefined ? { text: job.text } : {}),
          ...(draftText !== undefined ? { draftText } : {}),
          pollMs,
          tainted: false,
          ...(job.stopReason !== undefined ? { stopReason: describeStop(job.stopReason) } : {}),
          ...(job.bot !== undefined ? { unread: botHead?.unread ?? 0 } : {}),
          ...(job.error !== undefined ? { error: job.error } : {}),
          ...(job.pending &&
          (job.pending.tool !== "personal_memory" || (ctx.holder === undefined && ctx.cap === undefined && asker === job.owner))
            ? {
                pending: {
                  callId: job.pending.callId,
                  tool: job.pending.tool,
                  input: job.pending.input,
                },
              }
            : {}),
          ...(job.question
            ? {
                question: {
                  callId: job.question.callId,
                  prompt: job.question.prompt,
                  options: [...job.question.options],
                },
              }
            : {}),
          ...(job.plan.length > 0
            ? {
                plan: job.plan.map((s) => ({
                  title: s.title,
                  status: s.status,
                })),
              }
            : {}),
          ...(job.checkpoints.length > 0
            ? {
                checkpoints: job.checkpoints.map((c) => ({
                  seq: c.seq,
                  label: c.label,
                  createdAt: c.createdAt,
                  bytes: c.bytes,
                })),
              }
            : {}),
          ...(available && job.deliverables.length > 0
            ? {
                deliverables: job.deliverables.map((d) => ({
                  id: d.id,
                  kind: d.kind,
                  title: d.title,
                  summary: d.summary,
                  body: d.body,
                  createdAt: d.createdAt,
                  ...(d.blobs && d.blobs.length > 0
                    ? {
                        blobs: d.blobs.map((b) => ({
                          path: b.path,
                          cid: b.cid,
                          mime: b.mime,
                          size: b.size,
                          ...(b.alt !== undefined ? { alt: b.alt } : {}),
                        })),
                      }
                    : {}),
                })),
              }
            : {}),
          events: events.map((ev) => {
            const message = chat && ev.kind === "user" ? asObject(JSON.parse(ev.data)) : undefined;
            if (!message) return { ...ev };
            const inChat = direct && message.inChat !== false;
            return { ...ev, data: JSON.stringify({ ...message, inChat }) };
          }),
        };
      },
      async approve(input, ctx) {
        const asker = requireAsker(ctx.asker);
        if (assistant.owns(input.job)) return assistant.approve(input, { asker, delegated: !!(ctx.holder || ctx.cap) });
        return runner.approve(asker, {
          delegated: ctx.holder !== undefined || ctx.cap !== undefined,
          job: input.job,
          callId: input.callId,
          allow: input.allow,
          ...(input.input !== undefined ? { input: input.input } : {}),
        });
      },
      async say(input, ctx) {
        const asker = requireAsker(ctx.asker);
        if (assistant.owns(input.job)) return assistant.say(input, { asker, delegated: !!(ctx.holder || ctx.cap) });
        const attachments = parseInputAttachments(input.attachments);
        return runner.sayChat(asker, input.job, input.text, {
          ...(input.articleStyles !== undefined ? { articleStyles: input.articleStyles } : {}),
          ...(input.projectContext !== undefined ? { projectContext: input.projectContext } : {}),
          delegated: ctx.holder !== undefined || ctx.cap !== undefined,
          ...(input.uiLang && { uiLang: input.uiLang }),
          ...(attachments ? { attachments } : {}),
          ...(input.soul !== undefined ? { soul: input.soul } : {}),
          ...(input.pluginSchemas !== undefined ? { pluginSchemas: input.pluginSchemas } : {}),
        });
      },
      async stop(input, ctx) {
        const asker = requireAsker(ctx.asker);
        if (assistant.owns(input.job)) return assistant.stop(input, { asker, delegated: !!(ctx.holder || ctx.cap) });
        const res = runner.stop(asker, input.job);
        await opts.getSandbox()?.closeSession?.(input.job);
        return res;
      },
      async list(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const limit = Math.max(1, Math.min(100, Math.trunc(input.limit === undefined ? 20 : Number(input.limit))));
        const jobs = runner.list(asker, limit, input.owner, input.bot);
        const fresh = await assistant.list({ owner: input.owner, bot: input.bot, limit }, { asker, delegated: !!(ctx.holder || ctx.cap) });
        const legacy = jobs.map((j) => ({
          job: j.id,
          ...taskProject(j.clientId),
          ...(j.bot !== undefined ? { bot: j.bot } : {}),
          owner: j.owner,
          ...(j.holder !== undefined ? { holder: j.holder } : {}),
          ...(j.cap !== undefined ? { cap: j.cap } : {}),
          role: j.role,
          ...(j.profile !== undefined ? { profile: j.profile } : {}),
          state: j.state,
          ask: j.ask,
          steps: j.stepsUsed,
          tokens: j.tokensUsed,
          ...(j.model !== undefined ? { model: j.model } : {}),
          deliverableCount: j.deliverables.length,
          checkpointCount: j.checkpoints.length,
          createdAt: j.createdAt,
          updatedAt: j.updatedAt,
        }));
        return { jobs: [...legacy, ...fresh].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit) };
      },
      async checkpoints(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const res = runner.checkpointsList(asker, input.job);
        return {
          job: res.job,
          checkpoints: res.checkpoints.map((c) => ({
            seq: c.seq,
            label: c.label,
            createdAt: c.createdAt,
            bytes: c.bytes,
          })),
        };
      },
      async restore(input, ctx) {
        const asker = requireAsker(ctx.asker);
        return runner.restore(asker, {
          delegated: ctx.holder !== undefined || ctx.cap !== undefined,
          job: input.job,
          seq: Number(input.seq),
          ...(input.ask !== undefined ? { ask: input.ask } : {}),
        });
      },
      async "bot-home"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const bot = input.bot.trim();
        if (!bot) throw new SvcFailure("bad", "give a non-empty bot identifier");
        const owner = requirePersonalBotOwner(opts.city, asker, input.owner, isCoordinator);
        let head = opts.store.getBotHead(opts.city, owner, bot);
        if (input.markRead === true && head && head.unread > 0) {
          opts.store.upsertBotHead({
            city: opts.city,
            owner,
            bot,
            markRead: true,
            updatedAt: readNow(),
          });
          head = opts.store.getBotHead(opts.city, owner, bot);
        }
        const homeJob = head?.homeJobId
          ? opts.store.getOwnedJob(opts.city, owner, head.homeJobId)
          : opts.store.listJobsForOwner(opts.city, owner, 1, bot).find((job) => !taskProject(job.clientId).projectId);
        const direct = ctx.to === opts.city && ctx.holder === undefined && ctx.cap === undefined;
        const memoryCount =
          opts.store.countMemories(opts.city, owner, bot) + (direct ? opts.store.observations.count(opts.city, owner, bot) : 0);
        const routineCount = opts.store.countRoutines(opts.city, owner, bot);
        const updatedAt = head?.updatedAt ?? homeJob?.updatedAt;
        return {
          bot,
          owner,
          ...(homeJob ? { job: homeJob.id, state: homeJob.state } : {}),
          unread: head?.unread ?? 0,
          memoryCount,
          routineCount,
          ...(head?.latestCkptSeq !== undefined ? { workspaceSeq: head.latestCkptSeq } : {}),
          ...(head?.latestCkptBytes !== undefined ? { workspaceBytes: head.latestCkptBytes } : {}),
          ...(updatedAt !== undefined ? { updatedAt } : {}),
        };
      },
      async "bots-status"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const owner = requirePersonalBotOwner(opts.city, asker, input.owner, isCoordinator);
        const direct = ctx.to === opts.city && ctx.holder === undefined && ctx.cap === undefined;
        const studies = direct ? opts.store.studies.bots(opts.city, owner) : undefined;
        const botIds = [...new Set([...opts.store.listKnownBotsForOwner(opts.city, owner), ...(studies ?? [])])];
        const bots = botIds.map((bot) => {
          const head = opts.store.getBotHead(opts.city, owner, bot);
          const homeJob = head?.homeJobId
            ? opts.store.getOwnedJob(opts.city, owner, head.homeJobId)
            : opts.store.listJobsForOwner(opts.city, owner, 1, bot).find((job) => !taskProject(job.clientId).projectId);
          const memoryCount =
            opts.store.countMemories(opts.city, owner, bot) + (direct ? opts.store.observations.count(opts.city, owner, bot) : 0);
          const routineCount = opts.store.countRoutines(opts.city, owner, bot);
          const lastSummary = head?.lastSummary ?? (homeJob?.text?.trim() ? homeJob.text.trim().slice(0, 280) : undefined);
          const updatedAt = Math.max(head?.updatedAt ?? 0, homeJob?.updatedAt ?? 0);
          return {
            bot,
            owner,
            ...(studies?.has(bot) ? { hasStudy: true } : {}),
            ...(homeJob ? { job: homeJob.id, state: homeJob.state } : {}),
            unread: head?.unread ?? 0,
            memoryCount,
            routineCount,
            ...(lastSummary ? { lastSummary } : {}),
            updatedAt,
          };
        });
        return { bots };
      },
      async "roster-read"(_input, ctx) {
        return opts.store.rosters.read(rosterScope(opts.city, ctx, isCoordinator));
      },
      async "roster-save"(input, ctx) {
        return opts.store.rosters.save(rosterScope(opts.city, ctx, isCoordinator), input.base, input.state);
      },
      async "study-read"(input, ctx) {
        const scope = studyScope(opts.city, ctx, input.bot, isCoordinator);
        reviews.checkVersion();
        return opts.store.studies.read(scope);
      },
      async "study-save"(input, ctx) {
        const scope = studyScope(opts.city, ctx, input.bot, isCoordinator);
        reviews.checkVersion();
        return opts.store.studies.save(scope, input.base, input.state, readNow());
      },
      async "memory-list"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const cityScope = cityMemoryScope(asker, input, ctx);
        if (cityScope) return { memories: cityMemory.list(cityScope).map(publicCityMemory) };
        const bot = input.bot.trim();
        if (!bot) throw new SvcFailure("bad", "give a non-empty bot identifier");
        const owner = requirePersonalBotOwner(opts.city, asker, input.owner, isCoordinator);
        const items = opts.store.listMemories(opts.city, owner, bot);
        if (ctx.to === opts.city && ctx.holder === undefined && ctx.cap === undefined)
          items.push(...opts.store.observations.all(opts.city, owner, bot));
        return { memories: items.map(publicMemory) };
      },
      async "memory-save"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const cityScope = cityMemoryScope(asker, input, ctx);
        if (cityScope) return { memory: await saveCityMemory(cityScope, asker, input) };
        const owner = requirePersonalBotOwner(opts.city, asker, input.owner, isCoordinator);
        const direct = ctx.holder === undefined && ctx.cap === undefined;
        if (input.id?.startsWith("obs_")) {
          if (!direct || ctx.to !== opts.city) throw new SvcFailure("deny");
          return { memory: publicMemory(opts.store.observations.edit(opts.city, owner, input.bot, input.id, input.text, readNow())) };
        }
        const kind = input.kind ?? "general";
        if (kind !== "general" && kind !== "profile" && kind !== "project" && kind !== "article") {
          throw new SvcFailure("bad", "Unknown memory category.");
        }
        if (!direct && kind !== "general") throw new SvcFailure("deny", "Only the owner can set personal preferences.");
        if (kind === "article") {
          if (!isArticleOpening(input.text)) throw new SvcFailure("bad", "Choose an article opening.");
          if (
            input.id !== undefined &&
            !opts.store
              .listMemories(opts.city, owner, input.bot)
              .some((m) => m.id === input.id && m.origin === "owner" && m.kind === "article")
          )
            throw new SvcFailure("bad", "Choose the current article preference.");
        }
        const topic = kind === "article" ? "Article opening" : input.topic;
        const saved = opts.store.saveMemory({
          city: opts.city,
          owner,
          bot: input.bot,
          ...(direct ? { origin: "owner", kind } : {}),
          ...(input.id !== undefined ? { id: input.id } : {}),
          ...(topic !== undefined ? { topic } : {}),
          text: input.text,
          now: readNow(),
        });
        await runner.refreshBotWorkspaces(owner, saved.bot);
        return { memory: publicMemory(saved) };
      },
      async "memory-delete"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const cityScope = cityMemoryScope(asker, input, ctx);
        if (cityScope) {
          const expectedVersion =
            input.expectedVersion === undefined ? agentDb.getMemory(input.id)?.version : Number(input.expectedVersion);
          if (expectedVersion === undefined) return { deleted: false };
          const removed = await cityMemory.mutate(cityScope, { op: "remove", id: input.id, expectedVersion }, asker);
          if (!removed.ok && removed.code === "conflict")
            throw new SvcFailure("conflict", "The memory changed since it was read. Read it again.");
          return { deleted: removed.ok };
        }
        const owner = requirePersonalBotOwner(opts.city, asker, input.owner, isCoordinator);
        if (input.id.startsWith("obs_")) {
          if (ctx.to !== opts.city || ctx.holder !== undefined || ctx.cap !== undefined) throw new SvcFailure("deny");
          return { deleted: opts.store.observations.remove(opts.city, owner, input.bot, input.id) };
        }
        const deleted = opts.store.deleteMemory(opts.city, owner, input.bot, input.id);
        if (deleted) await runner.refreshBotWorkspaces(owner, input.bot.trim());
        return { deleted };
      },
      async "memory-search"(input, ctx) {
        const owner = workOwner(requireAsker(ctx.asker), input.scope);
        const limit = input.limit === undefined ? 10 : Number(input.limit);
        const hits = await cityMemory.searchCold({ slot: "city", city: opts.city, ownerDid: owner }, input.query, limit);
        return { hits: hits.map((hit) => ({ ...hit })) };
      },
      async "item-list"(input, ctx) {
        const owner = workOwner(requireAsker(ctx.asker), input.scope);
        const states = input.states as WorkItemState[] | undefined;
        const limit = input.limit === undefined ? 20 : Number(input.limit);
        return { items: agentDb.listWorkItems(opts.city, owner, states, limit).map((item) => publicItem(opts.city, item)) };
      },
      async "item-action"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const item = agentDb.getWorkItem(input.id);
        if (!item || item.city !== opts.city || (item.ownerDid === opts.city ? !isCoordinator(asker) : item.ownerDid !== asker))
          throw new SvcFailure("none", "No such work item.");
        const acted = agentDb.actOnWorkItem(item.id, input.action as WorkItemAction, {
          actor: asker,
          expectedVersion: Number(input.expectedVersion),
          ...(input.remindAt !== undefined ? { remindAt: Number(input.remindAt) } : {}),
        });
        if (acted.ok) return { item: publicItem(opts.city, acted.value) };
        if (acted.reason === "conflict") throw new SvcFailure("conflict", "Someone else changed the item first. Read it again.");
        if (acted.reason === "invalid") throw new SvcFailure("bad", `A ${item.state} item cannot be ${input.action}ed.`);
        throw new SvcFailure("none", "No such work item.");
      },
      async "routine-list"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        if (input.bot?.trim() === CITY_ASSISTANT_BOT) {
          cityRoutineCaller(asker, ctx);
          return { routines: agentDb.listRoutines(opts.city, opts.city).map((r) => publicCityRoutine(opts.city, r)) };
        }
        return {
          routines: routines
            .list(requirePersonalBotOwner(opts.city, asker, input.owner, isCoordinator), input.bot)
            .map(formatRoutineForRpc),
        };
      },
      async "routine-save"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        if (input.bot.trim() === CITY_ASSISTANT_BOT) {
          cityRoutineCaller(asker, ctx);
          if (input.owner !== undefined && input.owner !== opts.city) throw new SvcFailure("bad", "City checks belong to the city.");
          if (input.eventType !== undefined) throw new SvcFailure("bad", "City checks run on a schedule. Record rules are built in.");
          if (!input.schedule?.trim()) throw new SvcFailure("bad", "Give a schedule such as daily:09:00.");
          const schedule = input.schedule.trim();
          parseRoutineSchedule(schedule);
          const existing = input.id !== undefined ? agentDb.getRoutine(input.id) : undefined;
          if (input.id !== undefined && (!existing || existing.city !== opts.city)) throw new SvcFailure("none", "No such routine.");
          const saved = agentDb.saveRoutine({
            ...(input.id !== undefined ? { id: input.id } : {}),
            city: opts.city,
            ownerDid: opts.city,
            creatorDid: asker,
            name: input.name.trim(),
            prompt: input.prompt.trim(),
            schedule,
            timezone: validateRoutineTimezone(input.timezone),
            enabled: input.enabled ?? true,
            notifyChannel: input.notifyChannel === "webhook" ? "webhook" : "in_app",
            ...(input.quietHours ? { quietHours: { start: input.quietHours.start, end: input.quietHours.end } } : {}),
          });
          return { routine: publicCityRoutine(opts.city, saved) };
        }
        if (
          (ctx.holder || ctx.cap) &&
          (input.schedule?.trim().startsWith("draft-event:") ||
            (input.id && opts.store.getRoutine(opts.city, input.id.trim())?.schedule?.startsWith("draft-event:")))
        )
          throw new SvcFailure("deny", "Only the owner can set automatic event drafts.");
        const saved = routines.save(asker, {
          ...(input.id !== undefined ? { id: input.id } : {}),
          bot: input.bot,
          ...(input.owner !== undefined ? { owner: input.owner } : {}),
          ...(input.role !== undefined ? { role: input.role } : {}),
          name: input.name,
          prompt: input.prompt,
          ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
          ...(input.schedule !== undefined ? { schedule: input.schedule } : {}),
          ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
          ...(input.eventType !== undefined ? { eventType: input.eventType } : {}),
          ...(input.plugins !== undefined ? { plugins: input.plugins } : {}),
        });
        return {
          routine: formatRoutineForRpc(saved),
        };
      },
      async "routine-delete"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const city = agentDb.getRoutine(input.id);
        if (city && city.city === opts.city) {
          cityRoutineCaller(asker, ctx);
          return { deleted: agentDb.deleteRoutine(city.id) };
        }
        const deleted = routines.delete(asker, input.id, input.owner);
        return { deleted };
      },
      async "routine-run"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const city = agentDb.getRoutine(input.id);
        if (city && city.city === opts.city) {
          cityRoutineCaller(asker, ctx);
          const fired = await cityRoutines.fire(city);
          return {
            state: fired.state,
            ...(fired.job !== undefined ? { job: fired.job } : {}),
            ...(fired.check !== undefined ? { reason: fired.check } : {}),
            ...(fired.reason !== undefined ? { skipped: true, reason: fired.reason } : {}),
          };
        }
        return routines.runNow(asker, input.id, input.owner);
      },
      async handoff(input, ctx) {
        const asker = requireAsker(ctx.asker);
        return runner.handoff(asker, {
          ...(input.fromJob !== undefined ? { fromJob: input.fromJob } : {}),
          fromBot: input.fromBot,
          toBot: input.toBot,
          ...(input.owner !== undefined ? { owner: input.owner } : {}),
          ...(input.toRole !== undefined ? { toRole: input.toRole } : {}),
          summary: input.summary,
          ask: input.ask,
          ...(input.uiLang && { uiLang: input.uiLang }),
          ...(input.includeWorkspace !== undefined ? { includeWorkspace: input.includeWorkspace } : {}),
        });
      },
      async "pass-grant"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        if (!isCoordinator(asker)) throw new SvcFailure("deny", "only coordinators issue city agent passes");
        if (!opts.citySigner) throw new SvcFailure("busy", "city signer is not configured on this host");
        const bot = normalizeCityPassBotId(input.bot);
        const rawCan = (asArray(input.can) ?? []).filter((item): item is string => typeof item === "string");
        const can = validateCityPassCan(rawCan);
        const now = Math.trunc(readNow());
        let end: number | undefined;
        if (input.end !== undefined) {
          const parsedEnd = Math.trunc(Number(input.end));
          if (!Number.isSafeInteger(parsedEnd) || parsedEnd <= now) {
            throw new SvcFailure("bad", "end must be a future epoch millisecond timestamp");
          }
          end = parsedEnd;
        } else if (input.ttlSeconds !== undefined) {
          const ttl = Math.trunc(Number(input.ttlSeconds));
          if (!Number.isSafeInteger(ttl) || ttl < 1) {
            throw new SvcFailure("bad", "ttlSeconds must be a positive integer");
          }
          end = now + ttl * 1000;
        }
        const key = cityPassRecordKey(bot, input.key);
        const { who } = generateCityAgentKey();
        const body: ValueMap = {
          who,
          can,
          ...(end !== undefined ? { end } : {}),
        };
        const written = await opts.citySigner.putRecord(CAP_GRANT_TYPE, key, body);
        if ((written.stat !== "ok" && written.stat !== "have") || !written.cid) {
          throw new SvcFailure("busy", `could not sign city cap/grant record (${written.stat})`);
        }
        const saved = opts.store.upsertCityPass({
          city: opts.city,
          bot,
          key,
          who,
          cap: written.cid.toString(),
          can,
          ...(end !== undefined ? { end } : {}),
          now,
        });
        const live = opts.storage ? verifyLiveCityPass(opts.storage, opts.city, saved, now).active : true;
        return {
          pass: {
            bot: saved.bot,
            key: saved.key,
            who: saved.who,
            cap: saved.cap,
            can: [...saved.can],
            ...(saved.end !== undefined ? { end: saved.end } : {}),
            active: live,
            createdAt: saved.createdAt,
            updatedAt: saved.updatedAt,
          },
        };
      },
      async "pass-list"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        if (!isCoordinator(asker)) throw new SvcFailure("deny", "only coordinators list city agent passes");
        const now = Math.trunc(readNow());
        const rows = opts.store.listCityPasses(opts.city, input.bot);
        return {
          passes: rows.map((row) => ({
            bot: row.bot,
            key: row.key,
            who: row.who,
            cap: row.cap,
            can: [...row.can],
            ...(row.end !== undefined ? { end: row.end } : {}),
            active: opts.storage ? verifyLiveCityPass(opts.storage, opts.city, row, now).active : row.end === undefined || row.end > now,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          })),
        };
      },
      async "pass-revoke"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        if (!isCoordinator(asker)) throw new SvcFailure("deny", "only coordinators revoke city agent passes");
        if (!opts.citySigner) throw new SvcFailure("busy", "city signer is not configured on this host");
        const bot = normalizeCityPassBotId(input.bot);
        const existing = opts.store.getCityPass(opts.city, bot);
        if (!existing) return { revoked: false };
        const removed = await opts.citySigner.remove(CAP_GRANT_TYPE, existing.key);
        if (removed.stat !== "ok" && removed.stat !== "have") {
          throw new SvcFailure("busy", `could not revoke city cap/grant record (${removed.stat})`);
        }
        opts.store.deleteCityPass(opts.city, bot);
        return {
          revoked: true,
          ...(removed.cid ? { cid: removed.cid.toString() } : {}),
        };
      },
      async "publish-notice"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const viaCityPass = asker === opts.city && ctx.holder !== undefined && ctx.cap !== undefined;
        if (!viaCityPass && !isCoordinator(asker)) {
          throw new SvcFailure("deny", "publish-notice requires a city cap/grant pass or coordinator role");
        }
        if (!opts.citySigner) throw new SvcFailure("busy", "city signer is not configured on this host");
        const built = buildNoticePublishRecord(
          {
            text: input.text,
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.pinned === true ? { pinned: true } : {}),
            ...(input.key !== undefined ? { key: input.key } : {}),
            ...(input.bot !== undefined ? { bot: input.bot } : {}),
            ...(input.job !== undefined ? { job: input.job } : {}),
          },
          { agent: ctx.holder ?? asker, ...(ctx.cap !== undefined ? { cap: ctx.cap } : {}) },
        );
        const written = await opts.citySigner.putRecord("notice/post", built.key, built.body);
        if ((written.stat !== "ok" && written.stat !== "have") || !written.cid) {
          throw new SvcFailure("busy", `could not sign city notice (${written.stat})`);
        }
        return { key: built.key, cid: written.cid.toString(), type: "notice/post" };
      },
      async "publish-archive"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const viaCityPass = asker === opts.city && ctx.holder !== undefined && ctx.cap !== undefined;
        if (!viaCityPass && !isCoordinator(asker)) {
          throw new SvcFailure("deny", "publish-archive requires a city cap/grant pass or coordinator role");
        }
        if (!opts.citySigner) throw new SvcFailure("busy", "city signer is not configured on this host");
        const rawTags = asArray(input.tags)?.filter((item): item is string => typeof item === "string");
        const built = buildArchivePublishRecord(
          {
            title: input.title,
            ...(input.kind !== undefined ? { kind: input.kind } : {}),
            ...(input.text !== undefined ? { text: input.text } : {}),
            ...(input.url !== undefined ? { url: input.url } : {}),
            ...(input.about !== undefined ? { about: input.about } : {}),
            ...(input.desc !== undefined ? { desc: input.desc } : {}),
            ...(rawTags ? { tags: rawTags } : {}),
            ...(input.key !== undefined ? { key: input.key } : {}),
            ...(input.bot !== undefined ? { bot: input.bot } : {}),
            ...(input.job !== undefined ? { job: input.job } : {}),
          },
          { agent: ctx.holder ?? asker, ...(ctx.cap !== undefined ? { cap: ctx.cap } : {}) },
        );
        const written = await opts.citySigner.putRecord("arc/item", built.key, built.body);
        if ((written.stat !== "ok" && written.stat !== "have") || !written.cid) {
          throw new SvcFailure("busy", `could not sign city archive item (${written.stat})`);
        }
        return { key: built.key, cid: written.cid.toString(), type: "arc/item" };
      },
    },
    (asker) => asker === opts.city || (runner.isReady() ? opts.is(asker, readLive(opts.config.who)) : opts.is(asker, "coordinator")),
    {
      ...keyWards(opts.is),
      "pass-grant": ward(opts.is, ["coordinator"], "only coordinators issue city agent passes"),
      "pass-list": ward(opts.is, ["coordinator"], "only coordinators list city agent passes"),
      "pass-revoke": ward(opts.is, ["coordinator"], "only coordinators revoke city agent passes"),
    },
  );

  const checked: Provider = {
    ...svc,
    call(call, input, ctx) {
      const problem = agentInputProblem(call, input);
      return problem ? Promise.reject(new SvcFailure("bad", problem.text)) : svc.call(call, input, ctx);
    },
  };

  const purgeExpired = () =>
    agentDb.purgeExpiredJobs((job) => {
      try {
        opts.checkpoints?.deleteJob(job.city, job.ownerDid, job.id);
      } catch (err) {
        console.error("agent retention:", err);
      }
    });

  return { provider: checked, runner, gate, routines, manuscripts, engine, proactive: cityRoutines, purgeExpired };
}

export function summarizeCityServices(services: Services | undefined, city: string, asker: string): readonly ServiceSummary[] {
  if (!services) return [];
  const out: ServiceSummary[] = [];
  for (const p of services.of(city)) {
    if (p.description.name === name) continue;
    if (p.allows && !p.allows(asker)) continue;
    const calls: ServiceCallSummary[] = [];
    for (const [callName, callDesc] of Object.entries(p.description.calls)) {
      const ward = p.wards?.[callName];
      if (ward && !ward.allows(asker)) continue;
      const errsObj = asObject(callDesc.errs);
      const errs: Record<string, string> = {};
      if (errsObj) {
        for (const [ew, et] of Object.entries(errsObj)) {
          if (typeof et === "string") errs[ew] = et;
        }
      }
      calls.push({
        name: callName,
        ...(typeof callDesc.doc === "string" ? { doc: callDesc.doc } : {}),
        ...(callDesc.args !== undefined ? { args: callDesc.args } : {}),
        ...(callDesc.ret !== undefined ? { ret: callDesc.ret } : {}),
        ...(Object.keys(errs).length > 0 ? { errs } : {}),
      });
    }
    calls.sort((a, b) => a.name.localeCompare(b.name));
    out.push({
      name: p.description.name,
      ...(typeof p.description.doc === "string" ? { doc: p.description.doc } : {}),
      calls,
    });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

export class AgentToolsService extends Service {
  private readonly registry: ToolRegistry;
  private readonly city: string;

  constructor(ctx: Context, registry: ToolRegistry, city: string) {
    super(ctx, "tools");
    this.registry = registry;
    this.city = city;
  }

  register(spec: AgentToolRegistration) {
    return this.ctx.effect(() => this.registry.register(new PluginAgentTool(this.city, spec)), `tools.register(${spec.name})`);
  }
}

export class AgentHostService extends Service {
  constructor(ctx: Context) {
    super(ctx, "agent");
  }

  listServices(city: string, asker: string): readonly ServiceSummary[] {
    return summarizeCityServices(this.ctx.get("svc")?.services, city, asker);
  }
}

function readIronProxyConfig(config: LiveFields<Config>): IronProxyConfig | undefined {
  const proxyUrl = config.ironProxyUrl.trim();
  const caFile = config.ironProxyCaFile.trim();
  const rawTokens = config.ironProxyTokensEnv ? process.env[config.ironProxyTokensEnv] : undefined;
  const proxyTokens = parseProxyTokens(rawTokens);
  if (!proxyUrl && !caFile && Object.keys(proxyTokens).length === 0) return undefined;
  return {
    ...(proxyUrl ? { proxyUrl } : {}),
    ...(caFile ? { caFile } : {}),
    ...(Object.keys(proxyTokens).length > 0 ? { proxyTokens } : {}),
  };
}

function parseIntegrationList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function createHostSandbox(
  config: LiveFields<Config>,
  root: string,
  city: string,
  egressLive: Live<ExeEgressPolicy>,
  lifecycle: Pick<ExeDevSandboxOptions, "leases" | "onCleanupError" | "onProviderFailure">,
): SandboxBackend {
  const sshKeyPath = join(root, "exe-agent.key");
  const sshKnownHostsPath = join(root, "exe-agent.known_hosts");
  const hasSshDaemonCreds = existsSync(sshKeyPath) && existsSync(sshKnownHostsPath);
  return exeDevSandbox({
    baseUrl: config.exeBase,
    token: () => resolveExeSandboxToken(config, root, city),
    image: config.exeImage,
    baseVm: config.exeBaseVm,
    pool: () => resolveExeSandboxPool(root),
    egress: egressLive,
    sessionPauseTtlMs: config.sandboxPauseTtlMs,
    sessionIdleTtlMs: config.sandboxIdleTtlMs,
    maxSessions: config.sandboxMaxSessions,
    warmStandby: config.sandboxWarmStandby,
    ...(hasSshDaemonCreds ? { sshIdentityFile: sshKeyPath, sshKnownHostsFile: sshKnownHostsPath } : {}),
    ...lifecycle,
    integrations: () => {
      const configured = parseIntegrationList(readLive(config.exeIntegrations));
      if (configured.length > 0) return configured;
      return parseIntegrationList(process.env.EXE_INTEGRATIONS);
    },
    ironProxy: () => readIronProxyConfig(config),
  });
}

function writeLocalAgentBlob(root: string, bytes: Uint8Array, at: number): Cid {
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

export function apply(ctx: Context, config: Config): void {
  const city = operatedCity(ctx, name);
  const storage: Storage = ctx.records.storage;
  const root = storage.root;
  const store = new AgentStore(agentDbPath(root));
  const agentDb = new AgentDb(agentSqlitePath(root), storage.now);
  const checkpoints = new LocalDiskCheckpointStore(root);
  const log = ctx.logger(name);

  const {
    keys,
    store: keyStore,
    probe,
  } = watchKey(ctx, name, {
    keyEnv: config.keyEnv,
    probeMs: config.probeMs,
    prober: agentKeyProber(config.base),
    root,
    city,
  });
  const hub = new CityServiceHub({ root, city, timeoutMs: config.timeoutMs, warn: (line) => log.warn(line) });
  hub.bindContext(ctx);
  const meter = ctx.quota.meter(agentMeter(config));
  const agentBlobs = ctx.records.madeBlobs
    ? ctx.records.madeBlobs("agent")
    : {
        put: (bytes: Uint8Array, at: number) => writeLocalAgentBlob(root, bytes, at),
        sweep: () => undefined,
      };

  ctx.effect(() => {
    const sweep = () => {
      try {
        agentBlobs.sweep(storage.now() - AGENT_BLOB_KEEP_MS);
      } catch (err) {
        log.warn("could not sweep unreferenced agent blobs: %s", err instanceof Error ? err.message : String(err));
      }
    };
    sweep();
    const timer = setInterval(sweep, AGENT_BLOB_SWEEP_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  }, "agent blob sweep");

  const hasExeKey = (): boolean => resolveExeSandboxToken(config, root, city) !== undefined;
  const egressFor = (): ExeEgressPolicy => readLive(config.sandboxEgress) ?? DEFAULT_SANDBOX_EGRESS;
  const sandboxEgressLive = createVolatile<ExeEgressPolicy>(egressFor());
  const syncSandboxEgress = (): void => {
    updateVolatile(sandboxEgressLive, createVolatile<ExeEgressPolicy>(egressFor()));
  };
  ctx.on("svc/config", (changedCity) => {
    if (changedCity === city) syncSandboxEgress();
  });
  ctx.on("loader/volatile-update", () => syncSandboxEgress());

  const defaultSandbox = createHostSandbox(config, root, city, sandboxEgressLive, {
    leases: store.sandboxLeases(city),
    onCleanupError: (vmName, err) => log.warn("sandbox cleanup failed for %s: %s", vmName, err instanceof Error ? err.message : "unknown"),
    onProviderFailure: (phase, category, status, exit, detail) =>
      log.warn("exe.dev shared pool %s failed (%s, HTTP %d, exit %d)%s", phase, category, status, exit, detail ? `: ${detail}` : ""),
  });
  const attachments = new HostAttachmentStore(root);
  let hostSvc: AgentHostService | undefined;
  const getSandbox = (): SandboxBackend | undefined => (hasExeKey() ? defaultSandbox : undefined);
  const keepBlob = (bytes: Uint8Array): KeptBlobRef => {
    const cid = agentBlobs.put(bytes, storage.now());
    return { cid: cid.toString(), size: bytes.byteLength };
  };

  const citySigner: CityRecordSigner = {
    putRecord: (type, key, body) => ctx.cities.putRecord(type, key, body),
    remove: (type, key) => ctx.cities.remove(type, key),
  };

  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      store,
      hub,
      attachments,
      getSandbox,
      sandboxTimeoutMs: config.sandboxTimeoutMs,
      listServices: (asker) => (hostSvc ? hostSvc.listServices(city, asker) : summarizeCityServices(ctx.svc.services, city, asker)),
      keepBlob,
      imageTimeoutMs: config.imageTimeoutMs,
      is: (asker, who) => isWho(ctx, city, asker, who),
      citySigner,
      now: storage.now,
    }),
    attachments,
  );

  hostSvc = new AgentHostService(ctx);
  new AgentToolsService(ctx, tools, city);
  const sandboxPool = new LazySandbox({
    backend: getSandbox,
    db: agentDb,
    checkpoints,
    timeoutMs: () => readLive(config.sandboxTimeoutMs),
    now: storage.now,
    onError: (err) => log.warn("could not pause an idle cloud computer: %s", err instanceof Error ? err.message : String(err)),
  });
  const ledger = ctx.quota.city.ai;
  if (ledger) ctx.effect(() => ledger.bindPrice("sandbox", () => readLive(config.sandboxMicrosPerSecond)), "sandbox unit price");
  const cityMemory = new CityMemorySlot({ db: agentDb });
  const assistantSkills = () => ASSISTANT_SKILLS;
  const agentTools = new ToolsPolicy({
    registry: tools,
    sandbox: sandboxPool,
    cityMemory,
    skills: assistantSkills,
    sandboxTimeoutMs: () => readLive(config.sandboxTimeoutMs),
    is: (asker, who) => isWho(ctx, city, asker, who),
    currentCid: (owner, type, key) => storage.existing(owner)?.current(type, key)?.cid.toString() ?? null,
    now: storage.now,
  });

  const {
    provider: svc,
    runner,
    gate,
    manuscripts,
    proactive,
    purgeExpired,
  } = agentProvider({
    config: {
      ...config,
      sandboxEgress: sandboxEgressLive,
    },
    city,
    store,
    agentDb,
    agentTools,
    sandboxPool,
    cityMemory,
    assistantSkills,
    storage,
    checkpoints,
    tools,
    keys,
    hub,
    meter,
    ledger: ctx.quota.city.ai,
    completer: openAiCompleter(config.base, config.model, config.timeoutMs),
    getSandbox,
    getPublicGateUrl: () => {
      const site = ctx.cities.site()?.trim();
      if (!site) return undefined;
      return `${site.replace(/\/+$/, "")}/.well-known/pol-agent-gate`;
    },
    getCitySite: () => ctx.cities.site()?.trim(),
    citySigner,
    keepBlob,
    attachments,
    is: (asker, who) => isWho(ctx, city, asker, who),
    storeKey: keyStore,
    probe: () => probe.now(),
    noted: (by, on) => void ctx.cities.put("pol/keys", name, { by, on }),
    onStudyError: () => log.warn("Could not finish a writing review. Retrying later."),
    now: storage.now,
  });

  manuscripts.startTimer();
  proactive.startTimer();
  ctx.effect(() => {
    const sweep = () => {
      try {
        const removed = purgeExpired();
        if (removed > 0) log.info("removed %d expired personal jobs", removed);
      } catch (err) {
        log.warn("could not remove expired personal jobs: %s", err instanceof Error ? err.message : String(err));
      }
    };
    sweep();
    const timer = setInterval(sweep, PERSONAL_JOB_SWEEP_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  }, "personal job retention");
  ctx.on("records/kept", (header) => {
    if (header.to === city) {
      manuscripts.notify(header.type);
      proactive.poke();
    }
  });

  ctx.inject(["http"], (httpCtx) => {
    httpCtx.http.mount(gate.route());
  });

  ctx.svc.provide(city, svc);
  ctx.effect(
    () => async () => {
      runner.dispose();
      await Promise.allSettled([runner.drain(), manuscripts.drain(), defaultSandbox.dispose?.()]);
      store.close();
      agentDb.close();
    },
    "agent store and runner",
  );
}

export type { ValueMap };
export { description, ManuscriptWriterScheduler };
