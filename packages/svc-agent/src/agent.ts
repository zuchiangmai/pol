import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import {
  AssistantEntry,
  type ConversationId,
  type ConversationView,
  type ConversationWindow,
  type Cursor,
  type EntryId,
  type EntryRecord,
  InboxDoc,
  type InboxState,
  LiveDoc,
  type LiveState,
  type Observation,
  type Storage as PiStorage,
  ToolTask,
} from "@earendil-works/pi-durable";
import { ConfigIssue, field, fields, type Live, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import {
  AGENT_ATTACHMENT_CHUNK_BYTES,
  AGENT_ATTACHMENT_MAX_BYTES,
  AGENT_ATTACHMENT_MAX_COUNT,
  CITY_NOTE_LIMITS,
  description,
  type PolTurnEntry,
  type QueuedInputItem,
} from "@pol/contract/svc/agent";
import type { Services, Storage } from "@pol/host";
import type {} from "@pol/host/quota";
import {
  type AiBudget,
  type AiSlot,
  asArray,
  asObject,
  type CallContext,
  CityServiceHub,
  cityKeys,
  deepseekProber,
  isWho,
  type KeyState,
  type KeyStore,
  keyCalls,
  keyWards,
  type Meter,
  type MeterSpec,
  MODEL_STREAM_TIMEOUT_MS,
  openAiCompleter,
  operatedCity,
  type Provider,
  probeMsField,
  provider,
  SvcFailure,
  type Who,
  ward,
  watchKey,
  whoField,
} from "@pol/svc-kit";
import { RecapWait } from "@pol/svc-kit/archive-materials";
import { type Args, CAP_GRANT_TYPE, type Ret, type ValueMap } from "@pol/zu";
import { type Context, createVolatile, Service, updateVolatile } from "cordis";
import { type CheckpointStore, LocalDiskCheckpointStore } from "./checkpoints.ts";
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
import { cityNotes, createCityWork, evidencePolicy } from "./city-work.ts";
import { HostAttachmentStore, type TranscribeAudioFn } from "./deck-audio.ts";
import { isArticleOpening } from "./editorial-skills.ts";
import { registerPublicReads } from "./host-reads.ts";
import { ImConnectorService } from "./im-connector.ts";
import { createTelegramGuide } from "./im-guide.ts";
import { describeStop } from "./interruption.ts";
import { createAssignments } from "./job-assignments.ts";
import { createDelivery } from "./job-delivery.ts";
import { createMail } from "./mail.ts";
import { clientSubmissionKey, PolApprovalSignal, PolSessionMetaDoc, type PolSessionMetaState } from "./pi-extensions.ts";
import type { AgentCompleter } from "./pi-models.ts";
import { type AgentToolRegistration, PluginAgentTool } from "./plugin-tools.ts";
import { createJobInputs } from "./recap-refresh.ts";
import { recapStillPublic } from "./recap-sources.ts";
import { putStorageAgentBlob } from "./record-scope.ts";
import { canAccessJob, isPersonalBotOwner, requirePersonalBotOwner } from "./roles.ts";
import { type CityRoster, rosterScope } from "./roster.ts";
import { RoutineScheduler } from "./routines.ts";
import { AgentRunner, type StartAttachmentInput } from "./runner.ts";
import {
  DEFAULT_EXE_POOL,
  type ExeDevSandboxOptions,
  type ExeEgressPolicy,
  exeDevSandbox,
  type IronProxyConfig,
  isOpenSshPrivateKey,
  MAX_EXE_POOL_SESSIONS,
  normalizeOpenSshPrivateKey,
  parseProxyTokens,
  type SandboxBackend,
} from "./sandbox.ts";
import { changeSkill, skillCatalog, skillScope } from "./skill-catalog.ts";
import {
  type AgentJobRow,
  type AgentMemoryRow,
  type AgentRoutineRow,
  AgentStore,
  agentDbPath,
  approvalDetails,
  cleanRequestId,
  isEditorialJob,
  type OwnerQuestion,
  type PendingApproval,
} from "./store.ts";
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
import { isRetiredGroupRoundClientId, personalChat, shortTextsEnabled, taskProject } from "./turn-context.ts";
import type { AgentUploadStore } from "./upload-store.ts";
import {
  collectToolCallArgs,
  extractAssistantText,
  isHiddenRawEntry,
  isPrivateMemoryTool,
  isShortTextTool,
  projectEntriesForClient,
  projectLiveState,
  projectQueuedInputs,
  type ToolCallLookupItem,
  withoutLastReply,
} from "./view-projection.ts";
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

function personalBotScope(city: string, ctx: CallContext, bot: string, isAllowed: (did: string) => boolean) {
  if (!ctx.asker || ctx.to !== city || ctx.cap !== undefined || ctx.holder !== undefined) throw new SvcFailure("deny");
  const owner = requirePersonalBotOwner(city, ctx.asker, undefined, isAllowed);
  if (typeof bot !== "string" || !/^[a-z0-9_-]{1,64}$/i.test(bot)) throw new SvcFailure("bad", "Check the assistant identifier.");
  return { city, owner, bot };
}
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

export function parsePersonalAllowlist(raw: string | undefined): ReadonlySet<string> {
  if (!raw) return new Set();
  const out = new Set<string>();
  for (const token of raw.split(/[\s,]+/)) {
    const clean = token.trim();
    if (!clean) continue;
    if (!clean.startsWith("did:")) {
      throw new ConfigIssue(`personalAllowlist entries must start with did: (got ${clean})`);
    }
    out.add(clean);
  }
  return out;
}

function personalAllowlistField(): (value: unknown) => string {
  const read = field.string("");
  return (value: unknown) => {
    const raw = read(value);
    parsePersonalAllowlist(raw);
    return raw;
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
  readonly cityEditorial: Volatile<boolean>;
  readonly who: Volatile<Who>;
  readonly personalAllowlist: Volatile<string>;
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
  readonly exeIntegrations: Volatile<string>;
  readonly telegramManagerBotUsername: Volatile<string>;
  readonly telegramManagerTokenEnv: string;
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
  cityEditorial: field.volatile(field.boolean(true)),
  who: field.volatile(whoField("resident")),
  personalAllowlist: field.volatile(personalAllowlistField()),
  model: field.volatile(field.string("deepseek-flash")),
  defaultSlot: field.volatile(field.string("main")),
  tokensPerDay: field.volatile(field.integer(0, 1_000_000_000, 1_000_000)),
  cityTokensPerDay: field.volatile(field.integer(0, 10_000_000_000, 10_000_000)),
  microsPerMillionTokens: field.volatile(field.integer(0, 1_000_000_000, 420_000)),
  running: field.volatile(field.integer(1, MAX_EXE_POOL_SESSIONS, 8)),
  maxPerPerson: field.volatile(field.integer(1, MAX_EXE_POOL_SESSIONS, 4)),
  maxSteps: field.volatile(field.integer(0, 10_000, 0)),
  maxTokensPerJob: field.volatile(field.integer(0, 2_000_000, 0)),
  defaultStepTokens: field.volatile(field.integer(256, 64_000, 8_000)),
  maxChars: field.volatile(field.integer(2_000, 10_000_000, 160_000)),
  wallTimeMs: field.volatile(field.integer(5_000, 3_600_000, 600_000)),
  timeoutMs: field.volatile(field.integer(1_000, 600_000, MODEL_STREAM_TIMEOUT_MS)),
  imageTimeoutMs: field.volatile(field.integer(1_000, 1_800_000, 120_000)),
  probeMs: field.volatile(probeMsField()),
  sandboxEgress: field.volatile(field.optional(egressField())),
  sandboxTimeoutMs: field.volatile(field.integer(1_000, 3_600_000, 300_000)),
  sandboxPauseTtlMs: field.volatile(field.integer(1_000, 3_600_000, 60_000)),
  sandboxIdleTtlMs: field.volatile(field.integer(5_000, 7_200_000, 1_800_000)),
  sandboxMaxSessions: field.volatile(field.integer(1, MAX_EXE_POOL_SESSIONS, MAX_EXE_POOL_SESSIONS)),
  sandboxWarmStandby: field.volatile(field.integer(0, 32, 0)),
  exeIntegrations: field.volatile(field.string("")),
  telegramManagerBotUsername: field.volatile(field.string("")),
  telegramManagerTokenEnv: field.string("POL_TELEGRAM_MANAGER_BOT_TOKEN"),
});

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
    const keyFile = join(root, "exe-agent.key");
    if (existsSync(keyFile)) {
      try {
        const diskVal = readFileSync(keyFile, "utf8");
        if (isOpenSshPrivateKey(diskVal)) return diskVal;
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

function syncRuntimeSshKey(root: string, raw: string | undefined): string | undefined {
  const diskKeyPath = join(root, "exe-agent.key");
  if (existsSync(diskKeyPath)) return diskKeyPath;
  const runtimeKeyPath = join(root, "agent", "exe-ssh.key");
  const normalized = normalizeOpenSshPrivateKey(raw);
  if (!normalized) {
    rmSync(runtimeKeyPath, { force: true });
    return undefined;
  }
  mkdirSync(dirname(runtimeKeyPath), { recursive: true, mode: 0o700 });
  const existing = existsSync(runtimeKeyPath) ? readFileSync(runtimeKeyPath, "utf8") : undefined;
  if (existing !== normalized) {
    const tmpPath = `${runtimeKeyPath}.${randomUUID().slice(0, 8)}`;
    writeFileSync(tmpPath, normalized, { mode: 0o600 });
    chmodSync(tmpPath, 0o600);
    renameSync(tmpPath, runtimeKeyPath);
  } else {
    chmodSync(runtimeKeyPath, 0o600);
  }
  return runtimeKeyPath;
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
      ...(typeof obj.uploadId === "string" ? { uploadId: obj.uploadId } : {}),
      ...(typeof obj.skipModel === "boolean" ? { skipModel: obj.skipModel } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

export interface AgentProviderOptions {
  readonly config: LiveFields<Config>;
  readonly city: string;
  readonly store: AgentStore;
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
  readonly imFetch?: typeof fetch;
  readonly getTelegramManagerToken?: () => string | undefined;
  readonly citySigner?: CityRecordSigner;
  readonly keepBlob?: (bytes: Uint8Array, mime: string) => Promise<KeptBlobRef> | KeptBlobRef;
  readonly drawIllustration?: (req: IllustrationRequest) => Promise<IllustrationPicture>;
  readonly attachments?: HostAttachmentStore;
  readonly uploads?: AgentUploadStore;
  readonly transcribeAudio?: TranscribeAudioFn;
  readonly readWebPage?: ReadWebPageFn;
  readonly searchWeb?: SearchWebFn;
  readonly onJobClosed?: (jobId: string) => void;
  readonly resolveContextWindow?: (slot: AiSlot) => number | undefined;
  readonly is: (asker: string | undefined, who: Who) => boolean;
  readonly storeKey?: KeyStore;
  readonly probe?: () => Promise<void>;
  readonly noted?: (by: string, on: boolean) => void;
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
    updatedAt: m.updatedAt,
  };
}

function jobOperations(
  opts: AgentProviderOptions,
  now: () => number,
  isCoordinator: (asker: string) => boolean,
  canUsePersonal: (asker: string) => boolean,
) {
  const assignments = createAssignments(
    opts,
    now,
    isCoordinator,
    () => readLive(opts.config.enabled) && readLive(opts.config.cityEditorial),
  );
  return {
    assignments,
    delivery: createDelivery(opts, assignments, canUsePersonal, now),
    inputs: createJobInputs,
    work: createCityWork,
    mail: createMail,
    evidencePolicy,
  };
}

export type JobOperations = ReturnType<typeof jobOperations>;

export interface AgentProvider extends Provider {
  call(call: "view", input: ValueMap, ctx: CallContext): Promise<Ret<typeof description, "view">>;
  call(call: "entries", input: ValueMap, ctx: CallContext): Promise<Ret<typeof description, "entries">>;
  call(call: string, input: ValueMap, ctx: CallContext): Promise<ValueMap>;
  watch(call: "view", input: ValueMap, ctx: CallContext, signal: AbortSignal): AsyncIterable<Ret<typeof description, "view">>;
  watch(call: string, input: ValueMap, ctx: CallContext, signal: AbortSignal): AsyncIterable<ValueMap>;
}

export function agentProvider(opts: AgentProviderOptions): {
  readonly provider: AgentProvider;
  readonly runner: AgentRunner;
  readonly gate: WorkspaceTransferServer;
  readonly routines: RoutineScheduler;
  readonly im: ImConnectorService;
} {
  const readNow = opts.now ?? Date.now;
  const isCoordinator = (did: string): boolean => opts.is(did, "coordinator");
  const canUsePersonal = (did: string): boolean =>
    isCoordinator(did) || parsePersonalAllowlist(readLive(opts.config.personalAllowlist)).has(did);

  const gate =
    opts.gate ??
    new WorkspaceTransferServer({
      ...(opts.storage ? { storage: opts.storage } : {}),
      city: opts.city,
      isCoordinator,
      ...(opts.keepBlob ? { keepBlob: opts.keepBlob } : {}),
    });

  let im: ImConnectorService | undefined;

  const runner = new AgentRunner({
    operations: jobOperations(opts, readNow, isCoordinator, canUsePersonal),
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
    canUsePersonal,
    is: opts.is,
    ...(opts.keepBlob ? { keepBlob: opts.keepBlob } : {}),
    ...(opts.drawIllustration ? { drawIllustration: opts.drawIllustration } : {}),
    ...(opts.attachments ? { attachments: opts.attachments } : {}),
    ...(opts.uploads ? { uploads: opts.uploads } : {}),
    ...(opts.transcribeAudio ? { transcribeAudio: opts.transcribeAudio } : {}),
    ...(opts.readWebPage ? { readWebPage: opts.readWebPage } : {}),
    ...(opts.searchWeb ? { searchWeb: opts.searchWeb } : {}),
    ...(opts.onJobClosed ? { onJobClosed: opts.onJobClosed } : {}),
    onApprovalParked: (job, pending, question) => im?.onApprovalParked(job, pending, question),
    onApprovalSettled: (job, callId, resolution) => im?.onApprovalSettled(job, callId, resolution),
    onTurnFinished: (job, outcome) => im?.onTurnFinished(job, outcome),
    ...(opts.resolveContextWindow ? { resolveContextWindow: opts.resolveContextWindow } : {}),
    ...(opts.now ? { now: opts.now } : {}),
  });

  const imService = new ImConnectorService({
    city: opts.city,
    store: opts.store,
    runner,
    isCoordinator,
    canUsePersonal,
    ...(opts.getCitySite ? { getCitySite: opts.getCitySite } : {}),
    getTelegramManagerBotUsername: () => readLive(opts.config.telegramManagerBotUsername),
    getTelegramManagerToken:
      opts.getTelegramManagerToken ??
      (() => {
        const envKey = opts.config.telegramManagerTokenEnv?.trim();
        return envKey ? process.env[envKey]?.trim() || undefined : undefined;
      }),
    ...(opts.imFetch ? { fetchImpl: opts.imFetch } : {}),
    now: readNow,
  });
  im = imService;
  const telegram = createTelegramGuide({ city: opts.city, store: opts.store, service: imService, now: readNow });

  const routines = new RoutineScheduler({
    city: opts.city,
    store: opts.store,
    ...(opts.storage ? { storage: opts.storage } : {}),
    runner,
    isCoordinator,
    canUsePersonal,
    is: opts.is,
    editorialEnabled: () => readLive(opts.config.enabled) && readLive(opts.config.cityEditorial),
    now: readNow,
  });
  runner.onDispose(() => routines.dispose());
  runner.onDispose(() => imService.dispose());

  const requireAsker = (asker: string | undefined): string => {
    if (!asker) throw new SvcFailure("deny", "agent calls require an authenticated caller");
    return asker;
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

  const shutdown = new AbortController();
  runner.onDispose(opts.store.runtime.harness.subscribeClose(() => queueMicrotask(() => shutdown.abort())));
  runner.onDispose(() => shutdown.abort());

  function directCaller(ctx: CallContext) {
    if (ctx.to !== opts.city || ctx.holder !== undefined || ctx.cap !== undefined)
      throw new SvcFailure("deny", "Only the owner can access personal assistants.");
    return requireAsker(ctx.asker);
  }

  function memoryScope(input: { bot: string; cityBot?: boolean; owner?: string }, ctx: CallContext, delegated = false) {
    const asker = delegated && !input.cityBot ? requireAsker(ctx.asker) : directCaller(ctx);
    const owner = requirePersonalBotOwner(opts.city, asker, input.owner, input.cityBot ? isCoordinator : canUsePersonal);
    const rawBot = input.bot.trim();
    if (!input.cityBot) {
      const isShared = rawBot === "" || rawBot === "shared";
      if (isShared && delegated) throw new SvcFailure("deny", "Only the owner can set personal preferences.");
      return { city: opts.city, owner, bot: isShared ? "shared" : rawBot };
    }
    if (!rawBot) throw new SvcFailure("bad", "Give a non-empty bot identifier.");
    const scope = { city: opts.city, owner, bot: rawBot };
    if (input.owner !== undefined) throw new SvcFailure("deny", "City assistants have no personal owner.");
    return skillScope(opts.store, scope, true);
  }

  function cityNote(bot: string, id: string, expectedUpdatedAt: number | bigint | undefined) {
    const note = cityNotes(opts.store, opts.city, bot).find((row) => row.id === id.trim());
    if (!note) throw new SvcFailure("none", "Choose a saved city assistant note.");
    if (note.updatedAt !== Number(expectedUpdatedAt)) throw new SvcFailure("conflict", "This note changed. Read the latest version first.");
    return note;
  }

  function personalHome(owner: string, bot: string, id?: string) {
    const job = id ? opts.store.getOwnedJob(opts.city, owner, id) : opts.store.listJobsForOwner(opts.city, owner, 1, bot)[0];
    return job && personalChat(job, opts.city, owner, bot) ? job : undefined;
  }

  function checkDelegation(ctx: CallContext, id: string) {
    if (ctx.holder === undefined && ctx.cap === undefined) return;
    const job = opts.store.peekJobInCity(opts.city, id);
    if (!job || !ctx.holder || !ctx.cap || job.holder !== ctx.holder || job.cap !== ctx.cap)
      throw new SvcFailure("deny", "This pass does not control this conversation.");
  }

  function clampViewLimit(raw: number | bigint | undefined): number {
    if (raw === undefined) return 50;
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n < 1) throw new SvcFailure("bad", "limit must be a positive integer");
    return Math.min(200, Math.max(1, n));
  }

  function parseCursorId(raw: number | bigint | undefined, name: string, minValue: number): number | undefined {
    if (raw === undefined) return undefined;
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n < minValue) throw new SvcFailure("bad", `${name} must be an integer >= ${minValue}`);
    return n;
  }

  async function resolveViewVisibility(job: Readonly<AgentJobRow>, ctx: CallContext, asker: string) {
    const delegated = ctx.holder !== undefined || ctx.cap !== undefined;
    const direct = job.asker === asker && job.holder === undefined && job.cap === undefined && !delegated;
    const assigned = isEditorialJob(job);
    const source = assigned || job.deliverables.length ? opts.store.recap(job.id) : undefined;
    const wait = assigned && !source ? asObject(JSON.parse(opts.store.recapTrigger(job.id) ?? "null"))?.waitingFor : undefined;
    const event = source?.event ?? (RecapWait.is(wait) ? wait.event : undefined);
    const authorized = !assigned || (!!event && (await runner.assignments.assignedToEditor(job, event, source, true)));
    const recap = job.deliverables.length ? source : undefined;
    const available =
      !recap ||
      ((job.state === "done" || job.state === "stopped" || job.state === "failed") &&
        !!opts.storage &&
        (job.payer !== opts.city || job.owner === opts.city || (assigned && authorized)) &&
        (await recapStillPublic(
          { city: opts.city, storage: opts.storage, now: readNow(), is: opts.is },
          recap,
          job.state === "done" ? "history" : "delivery",
        )));
    const withheld = assigned && (!authorized || !available);
    return { delegated, direct, assigned, available, withheld };
  }

  async function resolveJobTextValue(
    job: Readonly<AgentJobRow>,
    rawEntries: readonly EntryRecord[] | undefined,
  ): Promise<string | undefined> {
    if (job.text !== undefined) return job.text;
    const ref = job.textRef;
    if (!ref) return undefined;
    const hit = rawEntries?.find((entry) => Number(entry.conversationId) === ref.conversationId && Number(entry.id) === ref.entryId);
    if (hit && AssistantEntry.is(hit) && hit.model?.[0]?.role === "assistant") {
      return extractAssistantText(hit.model[0]);
    }
    const storage = await opts.store.openDurableStorage();
    const loaded = (await storage.entry(ref.conversationId as ConversationId, ref.entryId as EntryId, BACKGROUND_CONTEXT))?.entry;
    if (loaded && AssistantEntry.is(loaded) && loaded.model?.[0]?.role === "assistant") {
      return extractAssistantText(loaded.model[0]);
    }
    return undefined;
  }

  async function resolveSleepingApproval(
    job: Readonly<AgentJobRow>,
    liveDoc: Readonly<LiveState> | undefined,
    callMap: ReadonlyMap<string, ToolCallLookupItem>,
  ): Promise<{ readonly pending?: PendingApproval; readonly question?: OwnerQuestion }> {
    if (job.pending) {
      return {
        pending: job.pending,
        ...(job.question
          ? { question: job.question }
          : approvalDetails(job.pending).question
            ? { question: approvalDetails(job.pending).question }
            : {}),
      };
    }
    const sleepingSlot = liveDoc?.tools?.find((slot) => slot.status === "sleeping" && slot.taskId !== undefined);
    if (!sleepingSlot?.taskId) return {};
    const harness = runner.ensureHarness();
    const task = await harness.getTask(sleepingSlot.taskId, BACKGROUND_CONTEXT);
    if (
      !task ||
      task.kind !== ToolTask.definition.name ||
      task.state.status !== "sleeping" ||
      !task.state.signals?.some((sig) => sig.signal === PolApprovalSignal.name)
    ) {
      return {};
    }
    const args = callMap.get(sleepingSlot.callId)?.args ?? {};
    const pending: PendingApproval = {
      callId: sleepingSlot.callId,
      tool: sleepingSlot.name,
      input: JSON.stringify(args),
    };
    const question = approvalDetails(pending).question;
    return { pending, ...(question ? { question } : {}) };
  }

  async function hasVisibleEntryBefore(convId: ConversationId, maxEntryId: number): Promise<boolean> {
    if (maxEntryId < 1) return false;
    const storage = await opts.store.openDurableStorage();
    let cursor: Cursor | undefined;
    for (;;) {
      const page = await storage.scanEntries(
        { conversationId: convId, maxEntryId: maxEntryId as EntryId, order: "descending" },
        32,
        cursor,
        BACKGROUND_CONTEXT,
      );
      for (const entry of page.items) {
        if (!isHiddenRawEntry(entry)) return true;
      }
      if (!page.next) return false;
      cursor = page.next;
    }
  }

  async function hydrateLeadingShortTextCalls(
    convId: ConversationId,
    rawEntries: readonly EntryRecord[],
    callMap: Map<string, ToolCallLookupItem>,
  ): Promise<void> {
    const first = rawEntries[0];
    if (!first) return;
    let needsLookup = false;
    for (const entry of rawEntries) {
      const msg = entry.model?.[0];
      if (msg?.role === "toolResult" && isShortTextTool(msg.toolName) && !callMap.has(msg.toolCallId)) {
        needsLookup = true;
        break;
      }
    }
    if (!needsLookup || Number(first.id) <= 1) return;
    const storage = await opts.store.openDurableStorage();
    const prior = await storage.scanEntries(
      { conversationId: convId, maxEntryId: (Number(first.id) - 1) as EntryId, order: "descending" },
      16,
      undefined,
      BACKGROUND_CONTEXT,
    );
    for (const entry of [...prior.items].reverse()) {
      if (!AssistantEntry.is(entry)) continue;
      const msg = entry.model?.[0];
      if (msg?.role !== "assistant") continue;
      for (const part of msg.content) {
        if (part.type === "toolCall") {
          callMap.set(part.id, { tool: part.name, args: (asObject(part.arguments) ?? {}) as Record<string, unknown> });
        }
      }
    }
  }

  async function loadQueuedInputs(
    inboxDoc: Readonly<InboxState> | undefined,
    asker: string,
    ctx: CallContext,
    delegated: boolean,
    withheld: boolean,
  ): Promise<QueuedInputItem[]> {
    if (withheld || delegated || !inboxDoc?.items?.length) return [];
    const missingIds = inboxDoc.items
      .filter((item) => (item.mode === "steer" || item.mode === "followUp") && !asObject(item.entry?.data)?.requestId)
      .map((item) => item.id);
    const submissionRequestIds = new Map<number, string>();
    if (missingIds.length > 0) {
      const storage = await opts.store.openDurableStorage();
      for (const subId of missingIds) {
        const sub = await storage.submission(subId, BACKGROUND_CONTEXT);
        if (sub?.requestId) submissionRequestIds.set(Number(subId), sub.requestId);
      }
    }
    return projectQueuedInputs(inboxDoc, {
      asker,
      ...(ctx.holder !== undefined ? { holder: ctx.holder } : {}),
      ...(ctx.cap !== undefined ? { cap: ctx.cap } : {}),
      submissionRequestIds,
    });
  }

  function assembleViewFrame(params: {
    readonly job: Readonly<AgentJobRow>;
    readonly convId: ConversationId | undefined;
    readonly revision: number;
    readonly entries: PolTurnEntry[];
    readonly beforeEntryId: number | undefined;
    readonly hasMoreBefore: boolean;
    readonly live: Ret<typeof description, "view">["live"];
    readonly pending: PendingApproval | undefined;
    readonly question: OwnerQuestion | undefined;
    readonly queued: QueuedInputItem[];
    readonly metaDoc: Readonly<PolSessionMetaState> | undefined;
    readonly resolvedText: string | undefined;
    readonly asker: string;
    readonly visibility: {
      readonly delegated: boolean;
      readonly direct: boolean;
      readonly assigned: boolean;
      readonly available: boolean;
      readonly withheld: boolean;
    };
    readonly stream: boolean;
  }): Ret<typeof description, "view"> {
    const {
      job,
      convId,
      revision,
      entries,
      beforeEntryId,
      hasMoreBefore,
      live,
      pending,
      question,
      queued,
      metaDoc,
      resolvedText,
      asker,
      visibility,
      stream,
    } = params;
    const { delegated, direct, assigned, available, withheld } = visibility;
    const botHead = job.bot !== undefined ? opts.store.getBotHead(opts.city, job.owner, job.bot) : undefined;
    const hasBackgroundOrigin = metaDoc?.hasBackgroundOrigin ?? opts.store.hasBackgroundOrigin(job.id);
    const inChat = Boolean(direct && job.bot && job.owner === asker && !hasBackgroundOrigin);
    const delegatedChildren =
      !delegated && !withheld
        ? metaDoc?.delegatedChildren?.length
          ? [...metaDoc.delegatedChildren]
          : opts.store.delegatedChildrenForJob(job.id)
        : [];
    const errorKind = !withheld ? (metaDoc?.errorKind ?? opts.store.latestErrorKind(job.id)) : undefined;
    const effectiveState = job.state === "running" && pending ? "waiting_approval" : job.state;
    const recapProvenance = !withheld ? (metaDoc?.recapProvenance ?? opts.store.recapProvenanceForJob(job.id)) : undefined;
    const canSeePending = !withheld && pending !== undefined && (!isPrivateMemoryTool(pending.tool) || (!delegated && asker === job.owner));

    const meta: Ret<typeof description, "view">["meta"] = {
      state: effectiveState,
      owner: job.owner,
      role: job.role,
      steps: job.stepsUsed,
      tokens: job.tokensUsed,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      ...(job.bot !== undefined ? { bot: job.bot } : {}),
      ...taskProject(job.clientId),
      ...(job.holder !== undefined ? { holder: job.holder } : {}),
      ...(job.cap !== undefined ? { cap: job.cap } : {}),
      ...(job.profile !== undefined ? { profile: job.profile } : {}),
      ...(job.model !== undefined ? { model: job.model } : {}),
      ...(job.replyMode !== undefined ? { replyMode: job.replyMode } : {}),
      ask: job.ask,
      ...(!withheld && resolvedText !== undefined ? { text: resolvedText } : {}),
      ...(job.stopReason !== undefined ? { stopReason: describeStop(job.stopReason) } : {}),
      ...(!withheld && job.error !== undefined ? { error: job.error } : {}),
      ...(errorKind ? { errorKind } : {}),
      ...(job.bot !== undefined ? { unread: botHead?.unread ?? 0 } : {}),
      ...(!stream
        ? {
            pollMs:
              effectiveState === "running"
                ? live?.text !== undefined
                  ? 150
                  : 450
                : effectiveState === "queued"
                  ? Math.min(15000, Math.max(400, job.retryAt - readNow()))
                  : 0,
          }
        : {}),
      ...(inChat ? { inChat: true } : {}),
      ...(hasBackgroundOrigin ? { hasBackgroundOrigin: true } : {}),
      ...(delegatedChildren.length > 0 ? { delegatedChildren } : {}),
    };

    return {
      job: job.id,
      ...(convId !== undefined ? { conversationId: Number(convId) } : {}),
      revision,
      meta,
      entries: withheld ? [] : entries,
      ...(!withheld && hasMoreBefore && beforeEntryId !== undefined ? { beforeEntryId } : {}),
      hasMoreBefore: withheld ? false : hasMoreBefore,
      ...(!withheld && live !== undefined ? { live } : {}),
      ...(canSeePending
        ? {
            pending: {
              callId: pending.callId,
              tool: pending.tool,
              input: pending.input,
            },
          }
        : {}),
      ...(!withheld && question ? { question: { callId: question.callId, prompt: question.prompt, options: [...question.options] } } : {}),
      ...(!withheld && queued.length > 0 ? { queued } : {}),
      ...(!withheld &&
        available &&
        job.deliverables.length > 0 && {
          deliverables: job.deliverables.map(({ blobs, ...item }) => ({
            ...item,
            ...(blobs?.length ? { blobs: blobs.map((blob) => ({ ...blob })) } : {}),
          })),
        }),
      ...(!assigned &&
        !delegated &&
        job.checkpoints.length > 0 && {
          checkpoints: job.checkpoints.map(({ seq, label, createdAt, bytes }) => ({ seq, label, createdAt, bytes })),
        }),
      ...(!withheld && job.plan.length > 0 ? { plan: job.plan.map(({ title, status }) => ({ title, status })) } : {}),
      ...(recapProvenance ? { recapProvenance } : {}),
    };
  }

  async function readView(
    input: Args<typeof description, "view">,
    ctx: CallContext,
    stream = false,
  ): Promise<Ret<typeof description, "view">> {
    const asker = requireAsker(ctx.asker);
    checkDelegation(ctx, input.job);
    const limit = clampViewLimit(input.limit);
    const fromEntryId = parseCursorId(input.fromEntryId, "fromEntryId", 1);
    const job = runner.peekAccessibleJob(asker, input.job);
    const visibility = await resolveViewVisibility(job, ctx, asker);
    checkDelegation(ctx, job.id);

    const convId = (job.conversationId ?? (await opts.store.homeConversation(job.id))) as ConversationId | undefined;
    if (convId === undefined) {
      const live = projectLiveState(job, undefined, new Map(), {
        delegated: visibility.delegated,
        withheld: visibility.withheld,
        ...(job.replyMode ? { replyMode: job.replyMode } : {}),
        streamEnabled: process.env.POL_AGENT_STREAM !== "0",
      });
      return assembleViewFrame({
        job,
        convId: undefined,
        revision: 0,
        entries: [],
        beforeEntryId: undefined,
        hasMoreBefore: false,
        live,
        pending: job.pending,
        question: job.question,
        queued: [],
        metaDoc: undefined,
        resolvedText: job.text,
        asker,
        visibility,
        stream,
      });
    }

    const storage = await opts.store.openDurableStorage();
    const readDoc = async <T>(kind: string): Promise<T | undefined> => {
      const rec = await storage.findDocument(
        { kind, scope: { kind: "conversation", conversationId: convId } },
        "current",
        BACKGROUND_CONTEXT,
      );
      if (!rec) return undefined;
      const doc = await storage.document(rec.id, "current", BACKGROUND_CONTEXT);
      return doc?.value as T | undefined;
    };
    const [liveDoc, inboxDoc, metaDoc] = await Promise.all([
      job.state === "running"
        ? runner.ensureHarness().snapshot(LiveDoc, convId, BACKGROUND_CONTEXT)
        : readDoc<Readonly<LiveState>>(LiveDoc.definition.kind),
      readDoc<Readonly<InboxState>>(InboxDoc.definition.kind),
      readDoc<Readonly<PolSessionMetaState>>(PolSessionMetaDoc.definition.kind),
    ]);
    const rawEntries: EntryRecord[] = [];
    let hasMoreBefore = false;
    let beforeEntryId: number | undefined;

    if (!visibility.withheld) {
      if (fromEntryId !== undefined) {
        const maxScan = 2 * limit;
        let cursor: Cursor | undefined;
        do {
          const page = await storage.scanEntries(
            { conversationId: convId, minEntryId: fromEntryId as EntryId, order: "ascending" },
            Math.min(256, maxScan + 1 - rawEntries.length),
            cursor,
            BACKGROUND_CONTEXT,
          );
          rawEntries.push(...page.items);
          cursor = page.next;
        } while (cursor !== undefined && rawEntries.length <= maxScan);
        if (rawEntries.length > maxScan) {
          rawEntries.length = 0;
        } else {
          hasMoreBefore = await hasVisibleEntryBefore(convId, fromEntryId - 1);
          if (hasMoreBefore) beforeEntryId = rawEntries[0] ? Number(rawEntries[0].id) : fromEntryId;
        }
      }
      if (fromEntryId === undefined || (rawEntries.length === 0 && !hasMoreBefore)) {
        const collected: EntryRecord[] = [];
        let visibleCount = 0;
        let cursor: Cursor | undefined;
        let moreBefore = false;
        while (visibleCount <= limit) {
          const page = await storage.scanEntries({ conversationId: convId, order: "descending" }, 128, cursor, BACKGROUND_CONTEXT);
          for (const entry of page.items) {
            if (!isHiddenRawEntry(entry)) {
              if (visibleCount >= limit) {
                moreBefore = true;
                break;
              }
              visibleCount += 1;
            }
            collected.push(entry);
          }
          if (moreBefore || !page.next) break;
          cursor = page.next;
        }
        collected.reverse();
        rawEntries.push(...collected);
        hasMoreBefore = moreBefore;
      }
    }

    const callMap = collectToolCallArgs(rawEntries);
    if (!visibility.withheld) await hydrateLeadingShortTextCalls(convId, rawEntries, callMap);
    const hasBgOrigin = metaDoc?.hasBackgroundOrigin ?? opts.store.hasBackgroundOrigin(job.id);
    const inChat = Boolean(visibility.direct && job.bot && job.owner === asker && !hasBgOrigin);
    const syncedCalls = metaDoc?.syncedCalls?.length ? new Set(metaDoc.syncedCalls) : undefined;
    const projected = projectEntriesForClient(
      rawEntries,
      {
        delegated: visibility.delegated,
        isOwner: asker === job.owner,
        direct: visibility.direct,
        inChat,
        ...(job.replyMode ? { replyMode: job.replyMode } : {}),
        ...(syncedCalls ? { syncedCalls } : {}),
        fallbackAt: job.updatedAt,
      },
      callMap,
    ).entries;
    const entries = runner.holdsReply(job.id) ? withoutLastReply(projected) : projected;
    if (hasMoreBefore && beforeEntryId === undefined) {
      beforeEntryId = entries[0] !== undefined ? Number(entries[0].entryId) : undefined;
    }

    const [resolvedText, approval, queued] = await Promise.all([
      resolveJobTextValue(job, rawEntries),
      resolveSleepingApproval(job, liveDoc, callMap),
      loadQueuedInputs(inboxDoc, asker, ctx, visibility.delegated, visibility.withheld),
    ]);
    checkDelegation(ctx, job.id);
    const cutReplyPrefix = runner.getCutReplyPrefix(job.id);
    const live = projectLiveState(job, liveDoc, callMap, {
      delegated: visibility.delegated,
      withheld: visibility.withheld,
      ...(job.replyMode ? { replyMode: job.replyMode } : {}),
      ...(cutReplyPrefix !== undefined ? { cutReplyPrefix } : {}),
      streamEnabled: process.env.POL_AGENT_STREAM !== "0" && !runner.holdsReply(job.id),
    });

    const lastEntry = entries.at(-1);
    return assembleViewFrame({
      job,
      convId,
      revision: lastEntry !== undefined ? Number(lastEntry.entryId) : 0,
      entries,
      beforeEntryId,
      hasMoreBefore,
      live,
      pending: approval.pending,
      question: approval.question,
      queued,
      metaDoc,
      resolvedText,
      asker,
      visibility,
      stream,
    });
  }

  async function readEntries(input: Args<typeof description, "entries">, ctx: CallContext): Promise<Ret<typeof description, "entries">> {
    const asker = requireAsker(ctx.asker);
    checkDelegation(ctx, input.job);
    const limit = clampViewLimit(input.limit);
    const beforeCursor = parseCursorId(input.beforeEntryId, "beforeEntryId", 1);
    const afterCursor = parseCursorId(input.afterEntryId, "afterEntryId", 0);
    const job = runner.peekAccessibleJob(asker, input.job);
    const visibility = await resolveViewVisibility(job, ctx, asker);
    checkDelegation(ctx, job.id);

    const convId = (job.conversationId ?? (await opts.store.homeConversation(job.id))) as ConversationId | undefined;
    if (visibility.withheld || convId === undefined) {
      return { job: job.id, entries: [], hasMoreBefore: false, hasMoreAfter: false };
    }
    const minEntryId = afterCursor !== undefined ? afterCursor + 1 : undefined;
    const maxEntryId = beforeCursor !== undefined ? beforeCursor - 1 : undefined;
    if ((maxEntryId !== undefined && maxEntryId < 1) || (minEntryId !== undefined && maxEntryId !== undefined && minEntryId > maxEntryId)) {
      return { job: job.id, entries: [], hasMoreBefore: false, hasMoreAfter: false };
    }

    const harness = runner.ensureHarness();
    const metaDoc = await harness.snapshot(PolSessionMetaDoc, convId, BACKGROUND_CONTEXT);
    const storage = await opts.store.openDurableStorage();
    const forward = afterCursor !== undefined && beforeCursor === undefined;
    const rawEntries: EntryRecord[] = [];
    let visibleCount = 0;
    let hasMoreInDirection = false;
    let cursor: Cursor | undefined;

    for (;;) {
      const page = await storage.scanEntries(
        {
          conversationId: convId,
          ...(minEntryId !== undefined ? { minEntryId: minEntryId as EntryId } : {}),
          ...(maxEntryId !== undefined ? { maxEntryId: maxEntryId as EntryId } : {}),
          order: forward ? "ascending" : "descending",
        },
        128,
        cursor,
        BACKGROUND_CONTEXT,
      );
      for (const entry of page.items) {
        if (!isHiddenRawEntry(entry)) {
          if (visibleCount >= limit) {
            hasMoreInDirection = true;
            break;
          }
          visibleCount += 1;
        }
        rawEntries.push(entry);
      }
      if (hasMoreInDirection || !page.next) break;
      cursor = page.next;
    }

    if (!forward) rawEntries.reverse();
    const callMap = collectToolCallArgs(rawEntries);
    await hydrateLeadingShortTextCalls(convId, rawEntries, callMap);
    const hasBgOrigin = metaDoc?.hasBackgroundOrigin ?? opts.store.hasBackgroundOrigin(job.id);
    const inChat = Boolean(visibility.direct && job.bot && job.owner === asker && !hasBgOrigin);
    const syncedCalls = metaDoc?.syncedCalls?.length ? new Set(metaDoc.syncedCalls) : undefined;
    const { entries } = projectEntriesForClient(
      rawEntries,
      {
        delegated: visibility.delegated,
        isOwner: asker === job.owner,
        direct: visibility.direct,
        inChat,
        ...(job.replyMode ? { replyMode: job.replyMode } : {}),
        ...(syncedCalls ? { syncedCalls } : {}),
        fallbackAt: job.updatedAt,
      },
      callMap,
    );

    const firstEntryId = entries[0] !== undefined ? Number(entries[0].entryId) : undefined;
    const hasMoreBefore = forward ? await hasVisibleEntryBefore(convId, (firstEntryId ?? minEntryId ?? 1) - 1) : hasMoreInDirection;
    let hasMoreAfter = false;
    if (forward) {
      hasMoreAfter = hasMoreInDirection;
    } else if (beforeCursor !== undefined) {
      const probe = await storage.scanEntries(
        { conversationId: convId, minEntryId: beforeCursor as EntryId, order: "ascending" },
        32,
        undefined,
        BACKGROUND_CONTEXT,
      );
      hasMoreAfter = probe.items.some((entry) => !isHiddenRawEntry(entry));
    }
    const beforeEntryId = hasMoreBefore ? firstEntryId : undefined;
    checkDelegation(ctx, job.id);
    return {
      job: job.id,
      entries: !hasMoreAfter && runner.holdsReply(job.id) ? withoutLastReply(entries) : entries,
      ...(beforeEntryId !== undefined ? { beforeEntryId } : {}),
      hasMoreBefore,
      hasMoreAfter,
    };
  }

  const svc = provider(
    description,
    {
      ...baseKeyCalls,
      async state(input, ctx) {
        const attachmentLimits = {
          maxAttachmentBytes: AGENT_ATTACHMENT_MAX_BYTES,
          maxAttachmentChunkBytes: AGENT_ATTACHMENT_CHUNK_BYTES,
          maxAttachments: AGENT_ATTACHMENT_MAX_COUNT,
        };
        const direct = {
          ...(await baseKeyCalls.state(input, ctx)),
          ...(shortTextsEnabled() ? { shortTexts: true } : {}),
          ...attachmentLimits,
        };
        if (direct.key !== "missing" || !opts.hub) return direct;
        const activeTarget = opts.hub.aiChain("assistant")[0] ?? opts.hub.aiChain("main")[0];
        const fallbackTarget = opts.hub.routes().ai.assistant ?? opts.hub.routes().ai.main;
        const target = activeTarget ?? (opts.hub.hasConfiguredKey(fallbackTarget.provider) ? fallbackTarget : undefined);
        if (!target) return direct;
        if (input.check === true) await opts.hub.probe(target.provider);
        const snap = opts.hub.providerSnapshot(target.provider);
        return {
          ...(shortTextsEnabled() ? { shortTexts: true } : {}),
          ...attachmentLimits,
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
      async upload(input, ctx) {
        if (!ctx.asker) throw new SvcFailure("deny", "Sign in first.");
        if (ctx.to !== opts.city || ctx.holder !== undefined || ctx.cap !== undefined || ctx.asker === opts.city) {
          throw new SvcFailure("deny", "Only the owner can access personal assistants.");
        }
        return runner.uploadAttachment(ctx.asker, {
          name: input.name,
          mime: input.mime,
          bytes: input.bytes,
          ...(input.clientNonce !== undefined ? { clientNonce: input.clientNonce } : {}),
          ...(input.uploadId !== undefined ? { uploadId: input.uploadId } : {}),
          ...(input.offset !== undefined ? { offset: Number(input.offset) } : {}),
          ...(input.totalSize !== undefined ? { totalSize: Number(input.totalSize) } : {}),
          ...(input.done !== undefined ? { done: input.done } : {}),
        });
      },
      async start(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const attachments = parseInputAttachments(input.attachments);
        return runner.startChat(asker, {
          ...(input.replyMode !== undefined ? { replyMode: input.replyMode } : {}),
          ...(input.articleStyles !== undefined ? { articleStyles: input.articleStyles } : {}),
          ...(input.collaborators !== undefined ? { collaborators: input.collaborators } : {}),
          ...(input.selectedApps !== undefined ? { selectedApps: input.selectedApps } : {}),
          ...(input.interactionContext !== undefined ? { interactionContext: input.interactionContext } : {}),
          ...(input.id !== undefined ? { id: input.id } : {}),
          ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
          ...(input.bot !== undefined ? { bot: input.bot } : {}),
          ...(input.soul !== undefined ? { soul: input.soul } : {}),
          ...(input.continueBot !== undefined ? { continueBot: input.continueBot } : {}),
          ...(input.owner !== undefined ? { owner: input.owner } : {}),
          ...(ctx.holder !== undefined ? { holder: ctx.holder } : {}),
          ...(ctx.cap !== undefined ? { cap: ctx.cap } : {}),
          ...(input.role !== undefined ? { role: input.role } : {}),
          ...(input.profile !== undefined ? { profile: input.profile } : {}),
          ...(input.uses !== undefined ? { uses: input.uses } : {}),
          ask: input.ask,
          ...(input.uiLang && { uiLang: input.uiLang }),
          ...(input.plugins !== undefined ? { plugins: input.plugins } : {}),
          ...(input.pluginSchemas !== undefined ? { pluginSchemas: input.pluginSchemas } : {}),
          ...(attachments ? { attachments } : {}),
          ...(input.fromJob !== undefined ? { fromJob: input.fromJob } : {}),
          ...(input.fromCheckpoint !== undefined ? { fromCheckpoint: Number(input.fromCheckpoint) } : {}),
          ...(input.slot !== undefined ? { slot: input.slot } : {}),
          ...(input.think !== undefined ? { think: input.think } : {}),
          ...(input.maxSteps !== undefined ? { maxSteps: Number(input.maxSteps) } : {}),
        });
      },
      view: (input, ctx) => readView(input, ctx, false),
      entries: readEntries,
      async approve(input, ctx) {
        const asker = requireAsker(ctx.asker);
        checkDelegation(ctx, input.job);
        return runner.approveChat(asker, {
          delegated: ctx.holder !== undefined || ctx.cap !== undefined,
          ...(ctx.holder !== undefined ? { holder: ctx.holder } : {}),
          ...(ctx.cap !== undefined ? { cap: ctx.cap } : {}),
          ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
          ...(input.botGrants !== undefined ? { botGrants: input.botGrants } : {}),
          ...(input.pluginSchemas !== undefined ? { pluginSchemas: input.pluginSchemas } : {}),
          job: input.job,
          callId: input.callId,
          allow: input.allow,
          ...(input.input !== undefined ? { input: input.input } : {}),
        });
      },
      async say(input, ctx) {
        const asker = requireAsker(ctx.asker);
        checkDelegation(ctx, input.job);
        const attachments = parseInputAttachments(input.attachments);
        return runner.sayChat(asker, input.job, input.text, {
          ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
          ...(input.replyMode !== undefined ? { replyMode: input.replyMode } : {}),
          ...(input.articleStyles !== undefined ? { articleStyles: input.articleStyles } : {}),
          ...(input.collaborators !== undefined ? { collaborators: input.collaborators } : {}),
          ...(input.selectedApps !== undefined ? { selectedApps: input.selectedApps } : {}),
          ...(input.interactionContext !== undefined ? { interactionContext: input.interactionContext } : {}),
          delegated: ctx.holder !== undefined || ctx.cap !== undefined,
          ...(ctx.holder !== undefined ? { holder: ctx.holder } : {}),
          ...(ctx.cap !== undefined ? { cap: ctx.cap } : {}),
          ...(input.botGrants !== undefined ? { botGrants: input.botGrants } : {}),
          ...(input.uiLang && { uiLang: input.uiLang }),
          ...(attachments ? { attachments } : {}),
          ...(input.soul !== undefined ? { soul: input.soul } : {}),
          ...(input.pluginSchemas !== undefined ? { pluginSchemas: input.pluginSchemas } : {}),
        });
      },
      async stop(input, ctx) {
        const asker = requireAsker(ctx.asker);
        checkDelegation(ctx, input.job);
        return runner.stopChat(asker, input.job, input.requestId, {
          ...(ctx.holder !== undefined ? { holder: ctx.holder } : {}),
          ...(ctx.cap !== undefined ? { cap: ctx.cap } : {}),
        });
      },
      async list(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const jobs = runner.list(asker, input.limit === undefined ? 20 : Number(input.limit), input.owner, input.bot);
        await opts.store.persist();
        return {
          jobs: jobs
            .filter((job) => (ctx.holder === undefined && ctx.cap === undefined) || (job.holder === ctx.holder && job.cap === ctx.cap))
            .map((j) => ({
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
              checkpointCount: isEditorialJob(j) ? 0 : j.checkpoints.length,
              createdAt: j.createdAt,
              updatedAt: j.updatedAt,
            })),
        };
      },
      async checkpoints(input, ctx) {
        const asker = requireAsker(ctx.asker);
        checkDelegation(ctx, input.job);
        const res = runner.checkpointsList(asker, input.job);
        await opts.store.persist();
        checkDelegation(ctx, input.job);
        return {
          job: res.job,
          checkpoints: res.checkpoints.map(({ seq, label, createdAt, bytes }) => ({ seq, label, createdAt, bytes })),
        };
      },
      async restore(input, ctx) {
        const asker = requireAsker(ctx.asker);
        checkDelegation(ctx, input.job);
        return runner.restore(asker, {
          delegated: ctx.holder !== undefined || ctx.cap !== undefined,
          ...(ctx.holder !== undefined ? { holder: ctx.holder } : {}),
          ...(ctx.cap !== undefined ? { cap: ctx.cap } : {}),
          ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
          ...(input.botGrants !== undefined ? { botGrants: input.botGrants } : {}),
          ...(input.pluginSchemas !== undefined ? { pluginSchemas: input.pluginSchemas } : {}),
          job: input.job,
          seq: Number(input.seq),
          ...(input.ask !== undefined ? { ask: input.ask } : {}),
        });
      },
      async receipt(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const reqId = cleanRequestId(input.requestId);
        if (!reqId) return { found: false };
        const passScope = {
          ...(ctx.holder !== undefined ? { holder: ctx.holder } : {}),
          ...(ctx.cap !== undefined ? { cap: ctx.cap } : {}),
        };
        const row = opts.store.getReceipt(opts.city, asker, reqId, passScope);
        if (row) {
          if (row.operation === "mail-act") {
            if (ctx.holder !== undefined || ctx.cap !== undefined) {
              throw new SvcFailure("deny", "Only the owner can access personal assistants.");
            }
            if (!isPersonalBotOwner(opts.city, asker, asker, isCoordinator)) {
              return { found: false };
            }
            const stored = asObject(JSON.parse(row.responseJson));
            const storedId = asObject(stored?.item)?.id;
            const item = typeof storedId === "string" ? runner.mail.get(asker, storedId) : undefined;
            return {
              found: true,
              operation: row.operation,
              ...(item ? { item } : {}),
              createdAt: row.createdAt,
            };
          }
          const stored = asObject(JSON.parse(row.responseJson));
          const jobId = row.jobId ?? (typeof stored?.job === "string" ? stored.job : undefined);
          if (!jobId) return { found: false };
          const liveJob = opts.store.getJobInCity(opts.city, jobId);
          if (!liveJob || !opts.store.isReceiptCommitted(row)) {
            return { found: false };
          }
          checkDelegation(ctx, jobId);
          if (
            liveJob.dispatch?.kind === "evidence" ||
            isRetiredGroupRoundClientId(liveJob.clientId) ||
            !canAccessJob(opts.city, asker, liveJob.owner, isCoordinator) ||
            (liveJob.bot !== undefined && !isPersonalBotOwner(opts.city, asker, liveJob.owner, canUsePersonal)) ||
            (ctx.holder?.trim() ?? "") !== (liveJob.holder ?? "") ||
            (ctx.cap?.trim() ?? "") !== (liveJob.cap ?? "")
          ) {
            return { found: false };
          }
          const storedState = typeof stored?.state === "string" ? stored.state : undefined;
          const state = opts.store.settledReceiptState(row, liveJob, storedState);
          let entryId = row.entryId;
          if (entryId === undefined && liveJob.conversationId !== undefined && (row.operation === "start" || row.operation === "say")) {
            const durable = await opts.store.openDurableStorage();
            const sub = await durable.submissionByRequest(
              liveJob.conversationId as ConversationId,
              clientSubmissionKey(asker, reqId, ctx.holder, ctx.cap),
              BACKGROUND_CONTEXT,
            );
            if (sub?.type === "input" && sub.entry !== undefined) {
              entryId = Number(sub.entry);
            }
          }
          return {
            found: true,
            operation: row.operation,
            job: jobId,
            state,
            ...(entryId !== undefined && row.operation !== "stop" ? { entryId } : {}),
            ...(row.restoredSeq !== undefined ? { restoredSeq: row.restoredSeq } : {}),
            createdAt: row.createdAt,
          };
        }
        const legacy = opts.store.findLegacyClientReceipt(opts.city, asker, reqId, passScope);
        if (
          legacy &&
          legacy.job.dispatch?.kind !== "evidence" &&
          !isRetiredGroupRoundClientId(legacy.job.clientId) &&
          canAccessJob(opts.city, asker, legacy.job.owner, isCoordinator) &&
          (legacy.job.bot === undefined || isPersonalBotOwner(opts.city, asker, legacy.job.owner, canUsePersonal)) &&
          (ctx.holder?.trim() ?? "") === (legacy.job.holder ?? "") &&
          (ctx.cap?.trim() ?? "") === (legacy.job.cap ?? "")
        ) {
          checkDelegation(ctx, legacy.job.id);
          return {
            found: true,
            operation: "start",
            job: legacy.job.id,
            state: legacy.job.state,
            createdAt: legacy.createdAt,
          };
        }
        return { found: false };
      },
      async "bot-home"(input, ctx) {
        const asker = directCaller(ctx);
        const bot = input.bot.trim();
        if (!bot) throw new SvcFailure("bad", "give a non-empty bot identifier");
        const owner = requirePersonalBotOwner(opts.city, asker, input.owner, canUsePersonal);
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
        const homeJob = personalHome(owner, bot, head?.homeJobId);
        const memoryCount = opts.store.countMemories(opts.city, owner, bot);
        const routineCount = opts.store.countRoutines(opts.city, owner, bot);
        const updatedAt = head?.updatedAt ?? homeJob?.updatedAt;
        await opts.store.persist();
        return {
          bot,
          owner,
          ...(homeJob ? { job: homeJob.id, state: homeJob.state } : {}),
          unread: head?.unread ?? 0,
          memoryCount,
          routineCount,
          ...(head?.latestCkptSeq !== undefined ? { workspaceSeq: head.latestCkptSeq } : {}),
          ...(head?.latestCkptBytes !== undefined ? { workspaceBytes: head.latestCkptBytes } : {}),
          maxAttachmentBytes: AGENT_ATTACHMENT_MAX_BYTES,
          maxAttachmentChunkBytes: AGENT_ATTACHMENT_CHUNK_BYTES,
          maxAttachments: AGENT_ATTACHMENT_MAX_COUNT,
          ...(updatedAt !== undefined ? { updatedAt } : {}),
        };
      },
      async "bots-status"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const owner = requirePersonalBotOwner(opts.city, asker, input.owner, canUsePersonal);
        if (ctx.holder !== undefined || ctx.cap !== undefined || ctx.to !== opts.city) return { bots: [] };
        const botIds = opts.store.listKnownBotsForOwner(opts.city, owner);
        const bots = botIds.map((bot) => {
          const head = opts.store.getBotHead(opts.city, owner, bot);
          const homeJob = personalHome(owner, bot, head?.homeJobId);
          const memoryCount = opts.store.countMemories(opts.city, owner, bot);
          const routineCount = opts.store.countRoutines(opts.city, owner, bot);
          const lastSummary = head?.lastSummary ?? (homeJob?.text?.trim() ? homeJob.text.trim().slice(0, 280) : undefined);
          const updatedAt = Math.max(head?.updatedAt ?? 0, homeJob?.updatedAt ?? 0);
          return {
            bot,
            owner,
            ...(homeJob ? { job: homeJob.id, state: homeJob.state } : {}),
            unread: head?.unread ?? 0,
            memoryCount,
            routineCount,
            ...(lastSummary ? { lastSummary } : {}),
            updatedAt,
          };
        });
        await opts.store.persist();
        return { bots };
      },
      async "mail-list"(_input, ctx) {
        const { owner } = rosterScope(opts.city, ctx, isCoordinator);
        return { items: runner.mail.list(owner) };
      },
      async "mail-act"(input, ctx) {
        const { owner } = rosterScope(opts.city, ctx, isCoordinator);
        const reqId = cleanRequestId(input.requestId);
        const passScope = {
          ...(ctx.holder !== undefined ? { holder: ctx.holder } : {}),
          ...(ctx.cap !== undefined ? { cap: ctx.cap } : {}),
        };
        return runner.withRequestLock(
          owner,
          reqId,
          async () => {
            const item = runner.mail.act(owner, input, passScope);
            await opts.store.persist();
            return { item };
          },
          passScope,
        );
      },
      async "roster-read"(_input, ctx) {
        return opts.store.rosters.read(rosterScope(opts.city, ctx, canUsePersonal));
      },
      async "roster-save"(input, ctx) {
        return opts.store.rosters.save(rosterScope(opts.city, ctx, canUsePersonal), input.base, input.state);
      },
      async "study-read"(input, ctx) {
        personalBotScope(opts.city, ctx, input.bot, canUsePersonal);
        return { revision: "0", state: "", learned: "[]", pending: false, conflict: false };
      },
      async "study-save"(input, ctx) {
        personalBotScope(opts.city, ctx, input.bot, canUsePersonal);
        return { revision: "0", state: "", learned: "[]", pending: false, conflict: false };
      },
      async "skill-list"(input, ctx) {
        const scope = skillScope(
          opts.store,
          personalBotScope(opts.city, ctx, input.bot, input.cityBot ? isCoordinator : canUsePersonal),
          input.cityBot,
        );
        return skillCatalog(opts.store, scope);
      },
      async "skill-change"(input, ctx) {
        const scope = skillScope(
          opts.store,
          personalBotScope(opts.city, ctx, input.bot, input.cityBot ? isCoordinator : canUsePersonal),
          input.cityBot,
        );
        const changed = changeSkill(opts.store, scope, input, readNow());
        if (!input.cityBot) await runner.refreshBotWorkspaces(scope.owner, scope.bot);
        return changed;
      },
      async "memory-list"(input, ctx) {
        const { city, owner, bot } = memoryScope(input, ctx);
        const items = input.cityBot ? cityNotes(opts.store, city, bot) : opts.store.listMemories(city, owner, bot);
        return { memories: items.map(publicMemory) };
      },
      async "memory-save"(input, ctx) {
        const delegated = ctx.holder !== undefined || ctx.cap !== undefined;
        if (
          delegated &&
          (!ctx.holder || !ctx.cap || ctx.to !== opts.city || input.id !== undefined || (input.kind ?? "general") !== "general")
        )
          throw new SvcFailure("deny", "Only the owner can set personal preferences.");
        const { city, owner, bot } = memoryScope(input, ctx, delegated);
        const kind = input.kind ?? "general";
        if (input.cityBot) {
          if (kind !== "general") throw new SvcFailure("bad", "City assistants accept general notes only.");
          if (
            input.text.length > CITY_NOTE_LIMITS.text ||
            (input.topic?.length ?? 0) > CITY_NOTE_LIMITS.topic ||
            (input.id === undefined && input.expectedUpdatedAt !== undefined)
          )
            throw new SvcFailure("bad", "Check the city assistant note.");
          return opts.store.transaction(() => {
            const previous = input.id === undefined ? undefined : cityNote(bot, input.id, input.expectedUpdatedAt);
            const saved = opts.store.saveMemory({
              city,
              owner,
              bot,
              origin: "owner",
              kind,
              appendOnly: true,
              id: previous?.id ?? `mem_${randomUUID()}`,
              topic: input.topic ?? previous?.topic ?? "General",
              text: input.text,
              now: previous ? Math.max(readNow(), previous.updatedAt + 1) : readNow(),
            });
            return { memory: publicMemory(saved) };
          });
        }
        if (kind !== "general" && kind !== "profile" && kind !== "project" && kind !== "article") {
          throw new SvcFailure("bad", "Unknown memory category.");
        }
        if (kind === "article") {
          if (!isArticleOpening(input.text)) throw new SvcFailure("bad", "Choose an article opening.");
          if (
            input.id !== undefined &&
            !opts.store.listMemories(opts.city, owner, bot).some((m) => m.id === input.id && m.origin === "owner" && m.kind === "article")
          )
            throw new SvcFailure("bad", "Choose the current article preference.");
        }
        const topic = kind === "article" ? "Article opening" : input.topic;
        const saved = opts.store.saveMemory({
          city: opts.city,
          owner,
          bot,
          ...(delegated ? { appendOnly: true } : { origin: "owner", kind }),
          ...(input.id !== undefined ? { id: input.id } : {}),
          ...(topic !== undefined ? { topic } : {}),
          text: input.text,
          now: readNow(),
        });
        await runner.refreshBotWorkspaces(owner, saved.bot);
        return { memory: publicMemory(saved) };
      },
      async "memory-delete"(input, ctx) {
        const { city, owner, bot } = memoryScope(input, ctx);
        if (input.cityBot)
          return opts.store.transaction(() => ({
            deleted: opts.store.deleteMemory(city, owner, bot, cityNote(bot, input.id, input.expectedUpdatedAt).id),
          }));
        const deleted = opts.store.deleteMemory(city, owner, bot, input.id);
        if (deleted) await runner.refreshBotWorkspaces(owner, bot);
        return { deleted };
      },
      async "routine-list"(input, ctx) {
        const asker = directCaller(ctx);
        return {
          routines: routines
            .list(requirePersonalBotOwner(opts.city, asker, input.owner, canUsePersonal), input.bot)
            .map(formatRoutineForRpc),
        };
      },
      async "routine-save"(input, ctx) {
        const asker = directCaller(ctx);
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
        const asker = directCaller(ctx);
        const deleted = routines.delete(asker, input.id, input.owner);
        return { deleted };
      },
      async "routine-run"(input, ctx) {
        const asker = directCaller(ctx);
        return routines.runNow(asker, input.id, input.owner);
      },
      async "pass-grant"(input, ctx) {
        const asker = directCaller(ctx);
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
        const { who, secretHex } = generateCityAgentKey();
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
          secretHex,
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
        const asker = directCaller(ctx);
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
        const asker = directCaller(ctx);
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
      async "im-guide"(input, ctx) {
        const { owner } = rosterScope(opts.city, ctx, isCoordinator);
        return telegram.guide(owner, input);
      },
      async "im-confirm"(input, ctx) {
        const { owner } = rosterScope(opts.city, ctx, isCoordinator);
        return telegram.confirm(owner, input);
      },
      async "im-list"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        if (ctx.holder !== undefined || ctx.cap !== undefined) {
          throw new SvcFailure("deny", "Only the owner can manage messaging channels.");
        }
        return imService.listChannels(asker, {
          ...(input.bot !== undefined ? { bot: input.bot } : {}),
          ...(input.owner !== undefined ? { owner: input.owner } : {}),
        });
      },
      async "im-connect"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        if (ctx.holder !== undefined || ctx.cap !== undefined) {
          throw new SvcFailure("deny", "Only the owner can manage messaging channels.");
        }
        return imService.connectChannel(asker, {
          platform: input.platform,
          bot: input.bot,
          ...(input.owner !== undefined ? { owner: input.owner } : {}),
          ...(input.token !== undefined ? { token: input.token } : {}),
          ...(input.mode !== undefined ? { mode: input.mode } : {}),
          ...(input.username !== undefined ? { username: input.username } : {}),
          ...(input.botLabel !== undefined ? { botLabel: input.botLabel } : {}),
        });
      },
      async "im-toggle"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        if (ctx.holder !== undefined || ctx.cap !== undefined) {
          throw new SvcFailure("deny", "Only the owner can manage messaging channels.");
        }
        return imService.toggleChannel(asker, {
          platform: input.platform,
          bot: input.bot,
          ...(input.owner !== undefined ? { owner: input.owner } : {}),
          enabled: input.enabled,
        });
      },
      async "im-disconnect"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        if (ctx.holder !== undefined || ctx.cap !== undefined) {
          throw new SvcFailure("deny", "Only the owner can manage messaging channels.");
        }
        return imService.disconnectChannel(asker, {
          platform: input.platform,
          bot: input.bot,
          ...(input.owner !== undefined ? { owner: input.owner } : {}),
        });
      },
    },
    (asker) =>
      asker === opts.city ||
      (asker !== undefined && canUsePersonal(asker)) ||
      (runner.isReady() ? opts.is(asker, readLive(opts.config.who)) : opts.is(asker, "coordinator")),
    {
      ...keyWards(opts.is),
      "pass-grant": ward(opts.is, ["coordinator"], "only coordinators issue city agent passes"),
      "pass-list": ward(opts.is, ["coordinator"], "only coordinators list city agent passes"),
      "pass-revoke": ward(opts.is, ["coordinator"], "only coordinators revoke city agent passes"),
    },
    {
      async *view(input, ctx, signal) {
        const closed = AbortSignal.any([signal, shutdown.signal]);
        const asker = requireAsker(ctx.asker);
        checkDelegation(ctx, input.job);
        const limit = clampViewLimit(input.limit);
        const fromEntryId = parseCursorId(input.fromEntryId, "fromEntryId", 1);
        const rawMin = fromEntryId !== undefined ? limit : Math.min(400, Math.max(limit * 3, 60));
        const rawMax = Math.max(2 * rawMin, 400);
        const window: ConversationWindow = {
          ...(fromEntryId !== undefined ? { from: fromEntryId as EntryId } : {}),
          min: rawMin,
          max: rawMax,
        };
        const harness = runner.ensureHarness();
        const delegated = ctx.holder !== undefined || ctx.cap !== undefined;

        let revision = 0;
        let dirty = true;
        let metaDirty = true;
        let harnessClosed = false;
        let latestRawView: ConversationView | undefined;
        let prevRawEntries: readonly EntryRecord[] | undefined;
        let prevRawBefore: EntryId | undefined;
        let prevInboxDoc: unknown;
        let cachedEntries: PolTurnEntry[] = [];
        let cachedCallMap = new Map<string, ToolCallLookupItem>();
        let cachedBeforeEntryId: number | undefined;
        let cachedHasMoreBefore = false;
        let cachedQueued: QueuedInputItem[] = [];
        let cachedWithheld = false;
        let lastFrame: Ret<typeof description, "view"> | undefined;
        let attachedConvId: ConversationId | undefined;
        let convObs: Observation<ConversationView> | undefined;
        let attachEpoch = 0;

        let wake: (() => void) | undefined;
        const notify = (isMeta: boolean) => {
          dirty = true;
          if (isMeta) metaDirty = true;
          wake?.();
        };

        const detachMeta = opts.store.onJobMetaChange(input.job, () => notify(true));
        const detachConv = () => {
          attachEpoch += 1;
          convObs?.detach();
          convObs = undefined;
          attachedConvId = undefined;
        };
        const stop = () => {
          detachMeta();
          detachConv();
          wake?.();
        };
        const detachClose = harness.subscribeClose(() => {
          harnessClosed = true;
          stop();
        });
        closed.addEventListener("abort", stop, { once: true });

        const readDocDirect = async <T>(storage: PiStorage, kind: string, convId: ConversationId): Promise<T | undefined> => {
          const rec = await storage.findDocument(
            { kind, scope: { kind: "conversation", conversationId: convId } },
            "current",
            BACKGROUND_CONTEXT,
          );
          if (!rec) return undefined;
          const doc = await storage.document(rec.id, "current", BACKGROUND_CONTEXT);
          return doc?.value as T | undefined;
        };

        const loadInitialDirect = async (storage: PiStorage, convId: ConversationId, withheld: boolean) => {
          const rawEntries: EntryRecord[] = [];
          let hasMoreBefore = false;
          let beforeEntryId: number | undefined;
          if (!withheld) {
            if (fromEntryId !== undefined) {
              const maxScan = 2 * limit;
              let cursor: Cursor | undefined;
              do {
                const page = await storage.scanEntries(
                  { conversationId: convId, minEntryId: fromEntryId as EntryId, order: "ascending" },
                  Math.min(256, maxScan + 1 - rawEntries.length),
                  cursor,
                  BACKGROUND_CONTEXT,
                );
                rawEntries.push(...page.items);
                cursor = page.next;
              } while (cursor !== undefined && rawEntries.length <= maxScan);
              if (rawEntries.length > maxScan) {
                rawEntries.length = 0;
              } else {
                hasMoreBefore = await hasVisibleEntryBefore(convId, fromEntryId - 1);
                if (hasMoreBefore) beforeEntryId = rawEntries[0] ? Number(rawEntries[0].id) : fromEntryId;
              }
            }
            if (fromEntryId === undefined || (rawEntries.length === 0 && !hasMoreBefore)) {
              const collected: EntryRecord[] = [];
              let visibleCount = 0;
              let cursor: Cursor | undefined;
              let moreBefore = false;
              while (visibleCount <= limit) {
                const page = await storage.scanEntries({ conversationId: convId, order: "descending" }, 128, cursor, BACKGROUND_CONTEXT);
                for (const entry of page.items) {
                  if (!isHiddenRawEntry(entry)) {
                    if (visibleCount >= limit) {
                      moreBefore = true;
                      break;
                    }
                    visibleCount += 1;
                  }
                  collected.push(entry);
                }
                if (moreBefore || !page.next) break;
                cursor = page.next;
              }
              collected.reverse();
              rawEntries.push(...collected);
              hasMoreBefore = moreBefore;
            }
          }
          return { rawEntries, hasMoreBefore, beforeEntryId };
        };

        try {
          while (!closed.aborted && !harnessClosed) {
            if (!dirty) {
              await new Promise<void>((resolve) => {
                wake = resolve;
              });
            }
            if (closed.aborted || harnessClosed) break;
            wake = undefined;
            dirty = false;

            const job = runner.peekAccessibleJob(asker, input.job);
            checkDelegation(ctx, job.id);
            const targetConvId =
              job.conversationId !== undefined
                ? (job.conversationId as ConversationId)
                : ((await opts.store.homeConversation(job.id)) as ConversationId | undefined);

            if (targetConvId !== attachedConvId) {
              detachConv();
              latestRawView = undefined;
              prevRawEntries = undefined;
              prevRawBefore = undefined;
              prevInboxDoc = undefined;
              cachedEntries = [];
              cachedCallMap = new Map();
              cachedBeforeEntryId = undefined;
              cachedHasMoreBefore = false;
              cachedQueued = [];
              metaDirty = true;
              if (targetConvId !== undefined) {
                const convId = targetConvId;
                const myEpoch = attachEpoch;
                attachedConvId = convId;
                const obsCtx = withAbortSignal(closed, BACKGROUND_CONTEXT);
                void harness
                  .observeConversation(
                    convId,
                    {
                      advance(call) {
                        if (call.kind === "value") {
                          latestRawView = call.value;
                          notify(false);
                        }
                      },
                      end() {
                        harnessClosed = true;
                        notify(true);
                      },
                    },
                    obsCtx,
                    window,
                  )
                  .then((obs) => {
                    if (closed.aborted || harnessClosed || myEpoch !== attachEpoch || attachedConvId !== convId) {
                      obs.detach();
                      return;
                    }
                    convObs = obs;
                    if (latestRawView === undefined) {
                      latestRawView = obs.value;
                      notify(false);
                    }
                  })
                  .catch(() => undefined);
              }
            }
            if (closed.aborted || harnessClosed) break;

            const rawView = latestRawView;
            const liveDoc = rawView?.docs[LiveDoc.definition.kind] as Readonly<LiveState> | undefined;
            const hasSleepingTool = Boolean(liveDoc?.tools?.some((slot) => slot.status === "sleeping"));
            const hadSleepingPending = Boolean(lastFrame?.pending);
            const entriesUnchanged = rawView !== undefined && rawView.entries === prevRawEntries && rawView.before === prevRawBefore;
            const inboxUnchanged = rawView !== undefined && rawView.docs[InboxDoc.definition.kind] === prevInboxDoc;

            if (
              lastFrame !== undefined &&
              !metaDirty &&
              job.state === lastFrame.meta.state &&
              entriesUnchanged &&
              inboxUnchanged &&
              !hasSleepingTool &&
              !hadSleepingPending &&
              rawView !== undefined
            ) {
              const cutReplyPrefix = runner.getCutReplyPrefix(job.id);
              const nextLive = projectLiveState(job, liveDoc, cachedCallMap, {
                delegated,
                withheld: cachedWithheld,
                ...(job.replyMode ? { replyMode: job.replyMode } : {}),
                ...(cutReplyPrefix !== undefined ? { cutReplyPrefix } : {}),
                streamEnabled: process.env.POL_AGENT_STREAM !== "0" && !runner.holdsReply(job.id),
              });
              if (JSON.stringify(nextLive) === JSON.stringify(lastFrame.live)) {
                continue;
              }
              const { live: _oldLive, ...baseFrame } = lastFrame;
              const frame: Ret<typeof description, "view"> = {
                ...baseFrame,
                ...(nextLive !== undefined ? { live: nextLive } : {}),
              };
              lastFrame = frame;
              yield frame;
              if (frame.meta.state !== "running" && frame.meta.state !== "queued" && frame.meta.state !== "waiting_approval") break;
              continue;
            }

            metaDirty = false;
            const visibility = await resolveViewVisibility(job, ctx, asker);
            cachedWithheld = visibility.withheld;
            checkDelegation(ctx, job.id);

            const storage = targetConvId !== undefined ? await opts.store.openDurableStorage() : undefined;
            const metaDoc =
              storage && targetConvId !== undefined
                ? await readDocDirect<Readonly<PolSessionMetaState>>(storage, PolSessionMetaDoc.definition.kind, targetConvId)
                : undefined;
            const hasBgOrigin = metaDoc?.hasBackgroundOrigin ?? opts.store.hasBackgroundOrigin(job.id);
            const inChat = Boolean(visibility.direct && job.bot && job.owner === asker && !hasBgOrigin);
            const syncedCalls = metaDoc?.syncedCalls?.length ? new Set(metaDoc.syncedCalls) : undefined;
            const projectOpts = {
              delegated: visibility.delegated,
              isOwner: asker === job.owner,
              direct: visibility.direct,
              inChat,
              ...(job.replyMode ? { replyMode: job.replyMode } : {}),
              ...(syncedCalls ? { syncedCalls } : {}),
              fallbackAt: job.updatedAt,
            };

            let effectiveLiveDoc = liveDoc;
            let rawForText = rawView?.entries;

            if (rawView !== undefined && targetConvId !== undefined) {
              if (!entriesUnchanged) {
                const canAppend =
                  prevRawEntries !== undefined &&
                  rawView.before === prevRawBefore &&
                  rawView.entries.length >= prevRawEntries.length &&
                  (prevRawEntries.length === 0 || rawView.entries[0] === prevRawEntries[0]);

                if (canAppend && prevRawEntries !== undefined) {
                  const deltaRaw = rawView.entries.slice(prevRawEntries.length);
                  cachedEntries = projectEntriesForClient(deltaRaw, projectOpts, cachedCallMap, cachedEntries).entries;
                  if (cachedEntries.length > 2 * limit) {
                    cachedEntries = cachedEntries.slice(-limit);
                    cachedHasMoreBefore = true;
                    cachedBeforeEntryId = cachedEntries[0] !== undefined ? Number(cachedEntries[0].entryId) : undefined;
                  }
                } else {
                  let rawSlice: EntryRecord[] = [...rawView.entries];
                  let scanBefore = rawView.before;
                  let callMap = collectToolCallArgs(rawSlice);
                  await hydrateLeadingShortTextCalls(targetConvId, rawSlice, callMap);
                  let { entries: allProjected } = projectEntriesForClient(rawSlice, projectOpts, callMap);
                  let moreBeforeInStore = false;

                  if (fromEntryId === undefined && allProjected.length < limit && scanBefore !== undefined && storage) {
                    const needed = limit - allProjected.length;
                    const olderRaw: EntryRecord[] = [];
                    let olderVisible = 0;
                    let cursor: Cursor | undefined;
                    while (olderVisible <= needed) {
                      const page = await storage.scanEntries(
                        { conversationId: targetConvId, maxEntryId: scanBefore, order: "descending" },
                        128,
                        cursor,
                        BACKGROUND_CONTEXT,
                      );
                      for (const entry of page.items) {
                        if (!isHiddenRawEntry(entry)) {
                          if (olderVisible >= needed) {
                            moreBeforeInStore = true;
                            break;
                          }
                          olderVisible += 1;
                        }
                        olderRaw.push(entry);
                      }
                      if (moreBeforeInStore || !page.next) break;
                      cursor = page.next;
                    }
                    if (olderRaw.length > 0) {
                      olderRaw.reverse();
                      rawSlice = olderRaw.concat(rawSlice);
                      callMap = collectToolCallArgs(rawSlice);
                      await hydrateLeadingShortTextCalls(targetConvId, rawSlice, callMap);
                      allProjected = projectEntriesForClient(rawSlice, projectOpts, callMap).entries;
                    }
                    scanBefore = undefined;
                  }

                  let sliced = allProjected;
                  let droppedFromFront = false;
                  if (fromEntryId === undefined && allProjected.length > limit) {
                    sliced = allProjected.slice(-limit);
                    droppedFromFront = true;
                  }
                  const earlierVisible =
                    droppedFromFront ||
                    moreBeforeInStore ||
                    (scanBefore !== undefined && (await hasVisibleEntryBefore(targetConvId, Number(scanBefore))));
                  cachedCallMap = callMap;
                  cachedEntries = sliced;
                  cachedHasMoreBefore = earlierVisible;
                  cachedBeforeEntryId = earlierVisible
                    ? sliced[0] !== undefined
                      ? Number(sliced[0].entryId)
                      : scanBefore !== undefined
                        ? Number(scanBefore) + 1
                        : undefined
                    : undefined;
                }
                prevRawEntries = rawView.entries;
                prevRawBefore = rawView.before;
              }
              if (!inboxUnchanged) {
                const inboxDoc = rawView.docs[InboxDoc.definition.kind] as Readonly<InboxState> | undefined;
                cachedQueued = await loadQueuedInputs(inboxDoc, asker, ctx, visibility.delegated, visibility.withheld);
                prevInboxDoc = inboxDoc;
              }
            } else if (storage && targetConvId !== undefined) {
              const [{ rawEntries, hasMoreBefore, beforeEntryId }, directLive, directInbox] = await Promise.all([
                loadInitialDirect(storage, targetConvId, visibility.withheld),
                job.state === "running"
                  ? harness.snapshot(LiveDoc, targetConvId, BACKGROUND_CONTEXT)
                  : readDocDirect<Readonly<LiveState>>(storage, LiveDoc.definition.kind, targetConvId),
                readDocDirect<Readonly<InboxState>>(storage, InboxDoc.definition.kind, targetConvId),
              ]);
              effectiveLiveDoc = directLive;
              rawForText = rawEntries;
              const callMap = collectToolCallArgs(rawEntries);
              if (!visibility.withheld) await hydrateLeadingShortTextCalls(targetConvId, rawEntries, callMap);
              const projected = projectEntriesForClient(rawEntries, projectOpts, callMap).entries;
              cachedCallMap = callMap;
              cachedEntries = projected;
              cachedHasMoreBefore = hasMoreBefore;
              cachedBeforeEntryId =
                hasMoreBefore && beforeEntryId === undefined
                  ? projected[0] !== undefined
                    ? Number(projected[0].entryId)
                    : undefined
                  : beforeEntryId;
              cachedQueued = await loadQueuedInputs(directInbox, asker, ctx, visibility.delegated, visibility.withheld);
            }
            if (closed.aborted || harnessClosed) break;

            const [resolvedText, approval] = await Promise.all([
              resolveJobTextValue(job, rawForText),
              resolveSleepingApproval(job, effectiveLiveDoc, cachedCallMap),
            ]);
            checkDelegation(ctx, job.id);
            const cutReplyPrefix = runner.getCutReplyPrefix(job.id);
            const live = projectLiveState(job, effectiveLiveDoc, cachedCallMap, {
              delegated: visibility.delegated,
              withheld: visibility.withheld,
              ...(job.replyMode ? { replyMode: job.replyMode } : {}),
              ...(cutReplyPrefix !== undefined ? { cutReplyPrefix } : {}),
              streamEnabled: process.env.POL_AGENT_STREAM !== "0" && !runner.holdsReply(job.id),
            });

            revision += 1;
            const frame = assembleViewFrame({
              job,
              convId: targetConvId,
              revision,
              entries: runner.holdsReply(job.id) ? withoutLastReply(cachedEntries) : cachedEntries,
              beforeEntryId: cachedBeforeEntryId,
              hasMoreBefore: cachedHasMoreBefore,
              live,
              pending: approval.pending,
              question: approval.question,
              queued: cachedQueued,
              metaDoc,
              resolvedText,
              asker,
              visibility,
              stream: true,
            });
            lastFrame = frame;
            yield frame;
            if (frame.meta.state !== "running" && frame.meta.state !== "queued" && frame.meta.state !== "waiting_approval") break;
          }
        } finally {
          closed.removeEventListener("abort", stop);
          detachClose();
          detachMeta();
          detachConv();
        }
      },
    },
  );

  return { provider: svc as AgentProvider, runner, gate, routines, im: imService };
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
  readonly work: AgentRunner["work"];
  readonly cityRoster: CityRoster;

  readonly assigningEditor: Pick<AgentRunner["assignments"]["editor"], "manage" | "progress">;

  constructor(ctx: Context, runner: AgentRunner, cityRoster: CityRoster) {
    super(ctx, "agent");
    this.work = runner.work;
    this.cityRoster = cityRoster;
    this.assigningEditor = {
      manage: (city, read) => runner.assignments.editor.manage(city, read),
      progress: (city, me, now, read) => runner.assignments.editor.progress(city, me, now, read),
    };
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
  lifecycle: Pick<ExeDevSandboxOptions, "leases" | "onCleanupError" | "onProviderFailure" | "onBeforeIdleEvict">,
): SandboxBackend {
  const sshKeyPath = join(root, "exe-agent.key");
  const sshKnownHostsPath = join(root, "exe-agent.known_hosts");
  const hasSshDaemonCreds = () =>
    existsSync(sshKnownHostsPath) && (existsSync(sshKeyPath) || isOpenSshPrivateKey(resolveExeSandboxToken(config, root, city)));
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
    sshIdentityFile: () => (hasSshDaemonCreds() ? syncRuntimeSshKey(root, resolveExeSandboxToken(config, root, city)) : undefined),
    sshKnownHostsFile: () => (existsSync(sshKnownHostsPath) ? sshKnownHostsPath : undefined),
    ...lifecycle,
    integrations: () => {
      const configured = parseIntegrationList(readLive(config.exeIntegrations));
      if (configured.length > 0) return configured;
      return parseIntegrationList(process.env.EXE_INTEGRATIONS);
    },
    ironProxy: () => readIronProxyConfig(config),
  });
}

export async function apply(ctx: Context, config: Config): Promise<void> {
  const city = operatedCity(ctx, name);
  const storage: Storage = ctx.records.storage;
  const root = storage.root;
  const store = await AgentStore.open(agentDbPath(root));
  const checkpoints = new LocalDiskCheckpointStore(root);
  const log = ctx.logger(name);

  const {
    keys,
    store: keyStore,
    probe,
  } = watchKey(ctx, name, {
    keyEnv: config.keyEnv,
    probeMs: config.probeMs,
    prober: deepseekProber(config.base),
    root,
    city,
  });
  const hub = new CityServiceHub({ root, city, timeoutMs: config.timeoutMs, warn: (line) => log.warn(line) });
  hub.bindContext(ctx);
  const meter = ctx.quota.meter(agentMeter(config));
  const agentBlobs = ctx.records.madeBlobs
    ? ctx.records.madeBlobs("agent")
    : {
        put: (bytes: Uint8Array, at: number) => putStorageAgentBlob(root, bytes, at),
        sweep: () => undefined,
      };

  ctx.effect(() => {
    const sweep = () => {
      try {
        agentBlobs.sweep(storage.now() - AGENT_BLOB_KEEP_MS, () => checkpoints.retainedBlobs());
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
  const egressFor = (): ExeEgressPolicy => readLive(config.sandboxEgress) ?? "none";
  const sandboxEgressLive = createVolatile<ExeEgressPolicy>(egressFor());
  const syncSandboxEgress = (): void => {
    updateVolatile(sandboxEgressLive, createVolatile<ExeEgressPolicy>(egressFor()));
  };
  ctx.on("svc/config", (changedCity) => {
    if (changedCity === city) syncSandboxEgress();
  });
  ctx.on("loader/volatile-update", () => syncSandboxEgress());

  let flushIdleComputer: ((sessionId: string) => Promise<void>) | undefined;
  const defaultSandbox = createHostSandbox(config, root, city, sandboxEgressLive, {
    leases: store.sandboxLeases(city),
    onCleanupError: (vmName, err) => log.warn("sandbox cleanup failed for %s: %s", vmName, err instanceof Error ? err.message : "unknown"),
    onProviderFailure: (phase, category, status, exit, detail) =>
      log.warn("exe.dev shared pool %s failed (%s, HTTP %d, exit %d)%s", phase, category, status, exit, detail ? `: ${detail}` : ""),
    onBeforeIdleEvict: (sessionId) => flushIdleComputer?.(sessionId),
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

  const toolService = new AgentToolsService(ctx, tools, city);
  registerPublicReads(toolService, storage, city);

  const {
    provider: svc,
    runner,
    routines,
    gate,
    im,
  } = agentProvider({
    config: {
      ...config,
      sandboxEgress: sandboxEgressLive,
    },
    city,
    store,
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
    now: storage.now,
  });
  hostSvc = new AgentHostService(ctx, runner, store.rosters.forCity(city));
  runner.ensureHarness();
  ctx.on("records/kept", (header) => routines.onRecordKept(header));
  await routines.start(() => log.warn("Could not refresh assistant reminders."));
  flushIdleComputer = (sessionId) => runner.flushComputerCheckpoint(sessionId);

  ctx.inject(["http"], (httpCtx) => {
    httpCtx.http.mount(gate.route());
    httpCtx.http.mount(im.route());
  });

  ctx.svc.provide(city, svc);
  ctx.effect(
    () => async () => {
      const rawDrainMs = process.env.POL_AGENT_DRAIN_MS;
      const parsedDrainMs = rawDrainMs !== undefined && rawDrainMs.trim() !== "" ? Number(rawDrainMs) : 15_000;
      const drainMs = Number.isFinite(parsedDrainMs) ? Math.min(60_000, Math.max(0, Math.trunc(parsedDrainMs))) : 15_000;
      if (drainMs > 0) await runner.drainForShutdown(drainMs);
      runner.dispose();
      await Promise.allSettled([runner.drain(), im.drain(), defaultSandbox.dispose?.()]);
      await store.close();
    },
    "agent store and runner",
  );
}

export type { ValueMap };
export { description };
