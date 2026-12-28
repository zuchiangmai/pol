import {
  type ActionOutcome,
  type AppCommandSummary,
  automaticArticle,
  cell,
  cityArticle,
  classifyServiceFailure,
  createReliableOutbox,
  createServiceClient,
  deriveKept,
  draftSchedule,
  formatOutboxScope,
  hashCommandInput,
  newRequestId,
  recapSource,
  type ServiceReadinessState,
} from "@pol/app-kit";
import type { description as demosDescription } from "@pol/contract/svc/demos";
import {
  AGENT_ATTACHMENT_HTTP_STREAM_MAX_BYTES,
  AGENT_ATTACHMENT_INLINE_MAX_BYTES,
  AGENT_ATTACHMENT_MAX_BYTES,
  AGENT_ATTACHMENT_MAX_COUNT,
  agentAttachmentChunkBytes,
  agentAttachmentMaxBytes,
  agentAttachmentMaxCount,
  normalizeDemosMessageBlocks,
} from "@pol/contract/svc/demos";
import { containsTelegramToken } from "@pol/contract/svc/telegram";
import { type Args, sha256, toHex, utf8, type ValueMap } from "@pol/zu";
import { type AdoptResult, adoptDeliverable, LOCAL_RECEIPTS_STORE_TYPE, parseStoredLocalReceipt, type SlideSource } from "./adopt.ts";
import { watchAgentEvents } from "./agent-events.ts";
import { archiveVerifiedRecap } from "./archive-recap.ts";
import {
  botRemovalBlock,
  cleanBotIdList,
  cleanPluginsList,
  type DemosPersonalBotRecord,
  hasOpenTask,
  hexId,
  projectDockSidebarBots,
  projectPersonalBotRoster,
  slugBotId,
} from "./bots.ts";
import { createBrainOperations } from "./brain.ts";
import {
  agentLimitMessage,
  collectGrantedPluginSchemasFromBus,
  coordinatorForbiddenOutcome,
  type DemosCtx,
  errorMessage,
  executeGrantedPluginAction,
  fetchMissingDeliverablePluginSummaries,
  invalidatePluginSchemaCache,
  isAgentStateUnconfigured,
  isDefiniteHostRefusal,
  isLostReceiptError,
  isPreWireOfflineError,
  serviceActionOutcome,
  signInRequiredOutcome,
} from "./bus.ts";
import { appAccess, delegatedJobs, directChat, editorialEvent, inChat, pendingInputs, selectedDraft } from "./chat.ts";
import {
  type ApprovalScope,
  type ConfigureInput,
  type DispatchOptions,
  type DispatchResult,
  demosCommands,
  type EventReminderSettings,
  eventReminderSettings,
  type RunPluginActionInput,
  type RunPluginActionResult,
  type SaveBotInput,
  type ScopedApprovalGrant,
} from "./commands.ts";
import { deviceCards } from "./device-cards.ts";
import { eventSource } from "./event-calendar.ts";
import { asksAboutReceipt, latestEventReceipt, readEventReceipt } from "./event-receipt.ts";
import { gardenActions, gardenAttachments, gardenBlobs, isGardenSite } from "./garden.ts";
import { type CardBridge, interactionQueue } from "./interaction-loop.ts";
import { LIBRARY_KEY_PREFIX, libraryItems, libraryKey, MAX_LIBRARY_STARS, readStars } from "./library.ts";
import {
  type AdoptTarget,
  applyEditedDeliverableText,
  archiveDeckCid,
  botPreviewText,
  type CachedJobMeta,
  canScopeToolApproval,
  cloudSetupIssue,
  DEFAULT_PERSONAL_BOTS,
  type DemosAttachment,
  type DemosBot,
  type DemosBotStatus,
  type DemosCheckpoint,
  type DemosDeliverable,
  type DemosDraftRef,
  type DemosImChannel,
  type DemosLocalStore,
  type DemosMemoryItem,
  type DemosModel,
  type DemosPendingSubmission,
  type DemosReceipt,
  type DemosRoutineItem,
  type DemosScope,
  type DemosSnapshot,
  type DemosTaskDetail,
  deliverableToMarkdown,
  isAgentRole,
  isPlainRecord,
  normalizePersistentRoomId,
  RETIRED_PRESET_BOT_IDS,
  resolveBotConnectedPlugins,
  SHARED_MEMORY_BOT,
  SYSTEM_PLUGIN_APPS,
  stripStandingInstructionsPrefix,
  type TurnCachePort,
  type UploadAttachmentInput,
  type UploadAttachmentResult,
  workEditionsOf,
} from "./model.ts";
import {
  assertServicePreflight,
  type DemosOutboxMeta,
  executionForJobState,
  lookupAgentJobMutationReceipt,
  lookupThreadSendReceipt,
} from "./outbox-sync.ts";
import { canReceiveInPost, childDrafts, sameArticle, verifiedArticle } from "./recap-delivery.ts";
import { signRequested } from "./record-sign.ts";
import { recoveryFor } from "./recovery.ts";
import {
  callThreadGet,
  extractSubscribeMessages,
  mapThreadState,
  mergeListedThreadSummary,
  mergeRemoteThreadSnapshot,
  messagesToTurnEntries,
  type RemoteThreadSnapshot,
  subscribeSnapshotToThreadSnapshot,
} from "./remote.ts";
import { createRosterSync, personalBotKey, preferredApps } from "./roster-sync.ts";
import { searchMessages } from "./search.ts";
import {
  currentHistory,
  entryCursor,
  MAX_CACHED_TASKS_ITEMS,
  MAX_DELETED_TASKS_ITEMS,
  type MemoryCache,
  memoryScope,
  needsRemoteHydration,
  parseRoutineItem,
  raceClockPause,
  toSummary,
} from "./storage.ts";
import { committedTurnsForTask, createTurnStore, liveTurnForTask, type WireWindowLike } from "./turn-store.ts";
import { type DemosAssistantTurn, parseEventJson } from "./turns.ts";
import { isRunning, taskSubscriptions } from "./watch.ts";
import { createWork } from "./work.ts";

export type { DemosCtx };

const NON_WEB_USES = ["records", "blobs", "vision", "art"] as const;
const WITH_WEB_USES = ["records", "blobs", "vision", "web", "art"] as const;
const CONNECTORS_STORE_TYPE = "demos/connectors";
const DEVICE_BOTS = "demos/bots";

function splitWireAttachments(attachments: readonly DemosAttachment[]): {
  readonly artifactIds: string[];
  readonly inlineAttachments: Array<{
    readonly name: string;
    readonly mime: string;
    readonly text?: string;
    readonly base64?: string;
    readonly cid?: string;
  }>;
} {
  const artifactIds: string[] = [];
  const inlineAttachments: Array<{
    readonly name: string;
    readonly mime: string;
    readonly text?: string;
    readonly base64?: string;
    readonly cid?: string;
  }> = [];
  for (const att of attachments) {
    const artId =
      att.artifactId?.trim() ||
      (att.text === undefined && att.base64 === undefined && att.cid === undefined ? att.uploadId?.trim() : undefined);
    if (artId) {
      artifactIds.push(artId);
      continue;
    }
    if (att.text !== undefined || att.base64 !== undefined || att.cid !== undefined) {
      inlineAttachments.push({
        name: att.name,
        mime: att.mime,
        ...(att.text !== undefined ? { text: att.text } : {}),
        ...(att.base64 !== undefined ? { base64: att.base64 } : {}),
        ...(att.cid !== undefined ? { cid: att.cid } : {}),
      });
    }
  }
  return { artifactIds, inlineAttachments };
}

function prefsKey(cityDid: string, me: string): string {
  return `prefs.${hashCommandInput({ cityDid, me })}`;
}

function botRemovalKey(cityDid: string, me: string, bot: string): string {
  return `personal-removed.${hashCommandInput({ cityDid, me, bot })}`;
}

function shortTextKey(cityDid: string, me: string, bot: string): string {
  return `short-texts.${hashCommandInput({ cityDid, me, bot })}`;
}

function personalBotScopeKey(cityDid: string, me: string): string {
  return JSON.stringify([cityDid, me]);
}

function parsePersonalBotRecord(value: Record<string, unknown>):
  | {
      readonly scopeKey: string;
      readonly record: DemosPersonalBotRecord;
    }
  | undefined {
  if (value.kind !== "personal") return undefined;
  const cityDid = typeof value.cityDid === "string" ? value.cityDid.trim() : "";
  const me = typeof value.me === "string" ? value.me.trim() : "";
  const id = typeof value.id === "string" ? value.id.trim() : "";
  if (!cityDid || !me || !id) return undefined;
  return {
    scopeKey: personalBotScopeKey(cityDid, me),
    record: {
      id,
      name: typeof value.name === "string" && value.name.trim() ? value.name.trim().slice(0, 120) : id,
      icon: typeof value.icon === "string" && value.icon.trim() ? value.icon.trim().slice(0, 48) : "seal:aegean",
      role: "general",
      prompt: typeof value.prompt === "string" ? value.prompt.slice(0, 4000) : "",
      plugins: cleanPluginsList(value.plugins),
      preferredApps: cleanPluginsList(value.preferredApps ?? value.plugins),
      ...(typeof value.profile === "string" && value.profile.trim() ? { profile: value.profile.trim().slice(0, 64) } : {}),
      ...(Array.isArray(value.uses)
        ? { uses: value.uses.filter((u): u is string => typeof u === "string" && u.trim() !== "").map((u) => u.trim().slice(0, 64)) }
        : {}),
      ...(value.restored === true ? { restored: true } : {}),
      removed: value.removed === true,
      updatedAt: Number(value.updatedAt ?? 0),
    },
  };
}

const REMINDERS_PREFIX = "reminders.";
function reminderKey(city: string, me: string): string {
  return REMINDERS_PREFIX + hashCommandInput({ city, me });
}

const MAX_APPROVAL_GRANTS = 64;
function approvalsKey(cityDid: string, me: string): string {
  return `approvals.${hashCommandInput({ cityDid, me })}`;
}

function toolApprovalFingerprint(tool: string, rawInput: string): string {
  return hashCommandInput({ tool, input: parseEventJson(rawInput) ?? rawInput });
}

function appApprovalFingerprint(app: string): string {
  return hashCommandInput({ kind: "app", app });
}

export function resolveTaskRoomId(task?: DemosTaskDetail, explicitRoomId?: string): string | undefined {
  const explicit = normalizePersistentRoomId(explicitRoomId);
  if (explicit) return explicit;
  if (!task) return undefined;
  const direct = normalizePersistentRoomId(task.roomId);
  if (direct) return direct;
  for (let i = task.events.length - 1; i >= 0; i--) {
    const ev = task.events[i];
    if (!ev) continue;
    const data = parseEventJson(ev.data);
    const eventRoom = normalizePersistentRoomId(data?.roomId) ?? normalizePersistentRoomId(data?.workRoomId);
    if (eventRoom) return eventRoom;
  }
  const entries = task.entries ?? [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (!entry?.data) continue;
    const data = parseEventJson(entry.data);
    const entryRoom = normalizePersistentRoomId(data?.roomId) ?? normalizePersistentRoomId(data?.workRoomId);
    if (entryRoom) return entryRoom;
  }
  return undefined;
}

function parseApprovalGrants(raw: unknown): {
  readonly grants: readonly ScopedApprovalGrant[];
  readonly migrated: boolean;
} {
  if (!isPlainRecord(raw) || !Array.isArray(raw.items)) return { grants: [], migrated: false };
  const byId = new Map<string, ScopedApprovalGrant>();
  let migrated = false;
  for (const item of raw.items) {
    if (!isPlainRecord(item)) continue;
    const kind = item.kind === "tool" || item.kind === "app" ? item.kind : undefined;
    const scope = item.scope === "assistant" || item.scope === "room" ? item.scope : undefined;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const target = typeof item.target === "string" ? item.target.trim() : "";
    const fingerprint = typeof item.fingerprint === "string" ? item.fingerprint.trim() : "";
    const rawBotId = typeof item.botId === "string" ? item.botId.trim() : "";
    const botId = rawBotId === "pol" ? "demos" : rawBotId;
    if (rawBotId === "pol") migrated = true;
    const roomId = normalizePersistentRoomId(item.roomId);
    const createdAt = Number(item.createdAt ?? 0);
    if (!kind || !scope || !id || !target || !fingerprint || !botId) continue;
    if (kind === "tool" && !canScopeToolApproval(target, "{}")) continue;
    if (scope === "room" && !roomId) continue;
    byId.set(id, {
      id,
      kind,
      target,
      fingerprint,
      scope,
      botId,
      ...(roomId ? { roomId } : {}),
      createdAt: Number.isFinite(createdAt) ? createdAt : 0,
    });
  }
  return {
    grants: [...byId.values()].sort((a, b) => a.createdAt - b.createdAt).slice(-MAX_APPROVAL_GRANTS),
    migrated,
  };
}

const PRELOADED_CHATS_ITEMS = 4;
const PRELOAD_CONCURRENCY_ITEMS = 2;
const CACHE_HYDRATE_CONCURRENCY_ITEMS = 4;
const PREFETCH_DEBOUNCE_MS = 80;
const WAKE_SYNC_THROTTLE_MS = 5_000;

interface LocalDemosState {
  readonly syncingHistory: boolean;
  readonly initialHistorySettled: boolean;
  readonly stateCheckInFlight: boolean;
  readonly turnCacheHydrating: boolean;
  readonly hydratingCacheBots: ReadonlySet<string>;
  readonly loadingBots: ReadonlySet<string>;
  readonly loadingJobs: ReadonlySet<string>;
  readonly searchRevision: number;
  readonly hydrated: boolean;
  readonly agentKeyState: "unknown" | "checking" | "setup" | "ready" | "offline";
  readonly busy: boolean;
  readonly webEnabled: boolean;
  readonly disabledPlugins: readonly string[];
  readonly pinnedBots: readonly string[];
  readonly hiddenBots: readonly string[];
  readonly unreadBots: readonly string[];
  readonly botOrder: readonly string[];
  readonly roster: { readonly main: string; readonly groups: Readonly<Record<string, string>> };
  readonly scope: DemosScope;
  readonly activeBotId?: string;
  readonly activeJobId?: string;
  readonly byJob: ReadonlyMap<string, DemosTaskDetail>;
  readonly stars: ReadonlyMap<string, readonly string[]>;
  readonly reminders: ReadonlyMap<string, EventReminderSettings>;
  readonly deletedJobs: ReadonlyMap<string, number>;
  readonly deviceRemovals: ReadonlySet<string>;
  readonly shortTextBots: ReadonlySet<string>;
  readonly supportsShortTexts: boolean;
  readonly personalBots: ReadonlyMap<string, ReadonlyMap<string, DemosPersonalBotRecord>>;
  readonly localReceipts: ReadonlyMap<string, DemosReceipt>;
  readonly botStatuses: ReadonlyMap<string, DemosBotStatus>;
  readonly memories: MemoryCache;
  readonly routines: ReadonlyMap<string, DemosRoutineItem>;
  readonly imChannels: ReadonlyMap<string, DemosImChannel>;
  readonly managedTelegramBotUsername?: string;
  readonly maxAttachmentBytes: number;
  readonly maxAttachmentChunkBytes?: number;
  readonly maxAttachmentHttpStreamBytes?: number;
  readonly maxAttachmentInlineBytes?: number;
  readonly maxAttachments: number;
  readonly plugins: readonly AppCommandSummary[];
  readonly approvalGrants: readonly ScopedApprovalGrant[];
  readonly personalAccess?: { readonly scope: string; readonly allowed: boolean };
  readonly error?: string;
}

function visibleTasks(local: LocalDemosState, me: string) {
  return [...local.byJob.values()]
    .filter(
      (task) => !RETIRED_PRESET_BOT_IDS.has(task.bot) && task.scope === "self" && task.owner === me && !local.deletedJobs.has(task.job),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || a.job.localeCompare(b.job));
}

const FALLBACK_BOT: DemosBot = DEFAULT_PERSONAL_BOTS[0] ?? {
  id: "demos",
  name: "Demos",
  icon: "tholos:emerald",
  scope: "self",
  role: "general",
  prompt: "",
  plugins: [],
  updatedAt: 0,
};

const EMPTY_SNAPSHOT: DemosSnapshot = {
  ready: false,
  mode: "none",
  connection: "absent",
  busy: false,
  webEnabled: true,
  me: "",
  city: null,
  cityClosed: false,
  canManageCity: false,
  scope: "self",
  activeBot: FALLBACK_BOT,
  bots: [],
  deletedBots: [],
  managedBotIds: [],
  botStatuses: {},
  memories: [],
  sharedMemories: [],
  routines: [],
  imChannels: [],
  maxAttachmentBytes: AGENT_ATTACHMENT_MAX_BYTES,
  maxAttachments: AGENT_ATTACHMENT_MAX_COUNT,
  plugins: [],
  disabledPlugins: [],
  pinnedBots: ["demos"],
  hiddenBots: [],
  unreadBots: [],
  botOrder: [],
  tasks: [],
  libraryTasks: [],
  starredItems: [],
  receipts: [],
};

export function demosStudio(ctx: DemosCtx): DemosModel {
  const initialLocal = (): LocalDemosState => ({
    hydrated: false,
    initialHistorySettled: !ctx["svc.demos"],
    stateCheckInFlight: Boolean(ctx["svc.demos"]),
    turnCacheHydrating: false,
    hydratingCacheBots: new Set(),
    loadingBots: new Set(),
    loadingJobs: new Set(),
    syncingHistory: Boolean(ctx["svc.demos"]),
    searchRevision: 0,
    agentKeyState: ctx["svc.demos"] ? "checking" : "unknown",
    busy: false,
    webEnabled: true,
    disabledPlugins: [],
    pinnedBots: ["demos"],
    hiddenBots: [],
    unreadBots: [],
    botOrder: [],
    roster: { main: "", groups: {} },
    scope: "self",
    byJob: new Map(),
    stars: new Map(),
    reminders: new Map(),
    deletedJobs: new Map(),
    deviceRemovals: new Set(),
    shortTextBots: new Set(),
    supportsShortTexts: false,
    personalBots: new Map(),
    localReceipts: new Map(),
    botStatuses: new Map(),
    memories: new Map(),
    routines: new Map(),
    imChannels: new Map(),
    maxAttachmentBytes: AGENT_ATTACHMENT_MAX_BYTES,
    maxAttachments: AGENT_ATTACHMENT_MAX_COUNT,
    plugins: [],
    approvalGrants: [],
  });

  const localState = cell(initialLocal());
  const hasPersonalAccess = (cityDid: string, me: string, canManageCity: boolean, local: LocalDemosState): boolean =>
    canManageCity ||
    (Boolean(cityDid && me) && local.personalAccess?.scope === personalBotScopeKey(cityDid, me) && local.personalAccess.allowed);
  const canUseCityServices = (): boolean => {
    const view = ctx.city.source.getSnapshot();
    return Boolean(view.me && view.did && view.holders.coordinator.includes(view.me));
  };
  const canUseAgentService = (): boolean => {
    const view = ctx.city.source.getSnapshot();
    const me = view.me ?? "";
    const cityDid = view.did;
    if (!me || !cityDid) return false;
    return hasPersonalAccess(cityDid, me, view.holders.coordinator.includes(me), localState.getSnapshot());
  };
  const agentClient = createServiceClient(ctx, "svc.demos", {
    requiresAuth: true,
    hasPermission: canUseAgentService,
  });
  const workflowClient = createServiceClient(ctx, "svc.workflow", {
    requiresAuth: true,
    hasPermission: () => canUseCityServices() && ctx.city.source.getSnapshot().closed === undefined,
  });
  const outbox = createReliableOutbox<DemosOutboxMeta>(ctx, {
    storeType: LOCAL_RECEIPTS_STORE_TYPE,
  });
  const MAX_WIRE_META_BYTES = 24_576;
  const MAX_IN_MEMORY_WIRE_ITEMS = 64;
  const inMemoryWirePayloads = new Map<string, Record<string, unknown>>();
  const rememberInMemoryWire = (scope: string, requestId: string, payload: Record<string, unknown>): void => {
    const key = `${scope}\0${requestId}`;
    if (inMemoryWirePayloads.has(key)) inMemoryWirePayloads.delete(key);
    while (inMemoryWirePayloads.size >= MAX_IN_MEMORY_WIRE_ITEMS) {
      const oldest = inMemoryWirePayloads.keys().next().value;
      if (oldest === undefined) break;
      inMemoryWirePayloads.delete(oldest);
    }
    inMemoryWirePayloads.set(key, payload);
  };
  const clearPendingTracking = (scope: string, requestId: string): void => {
    inMemoryWirePayloads.delete(`${scope}\0${requestId}`);
  };
  const buildWireRetryMeta = (scope: string, requestId: string, wirePayload: Record<string, unknown>): Record<string, string | boolean> => {
    const fullJson = JSON.stringify(wirePayload);
    if (utf8(fullJson).byteLength <= MAX_WIRE_META_BYTES) {
      return { wireJson: fullJson };
    }
    const { pluginSchemas: _schemas, ...withoutSchemas } = wirePayload;
    const noSchemasJson = JSON.stringify(withoutSchemas);
    if (utf8(noSchemasJson).byteLength <= MAX_WIRE_META_BYTES) {
      return { wireJson: noSchemasJson, omittedPluginSchemas: true };
    }
    rememberInMemoryWire(scope, requestId, wirePayload);
    const { attachments: _att, interactionContext: _ic, articleStyles: _as, ...slim } = withoutSchemas;
    const slimJson = JSON.stringify(slim);
    if (utf8(slimJson).byteLength <= MAX_WIRE_META_BYTES) {
      return {
        wireJson: slimJson,
        ...(wirePayload.pluginSchemas !== undefined ? { omittedPluginSchemas: true } : {}),
      };
    }
    return {};
  };
  const safeMetaText = (raw: string): string => (utf8(raw).byteLength <= 4_096 ? raw : raw.slice(0, 1_024));
  const isRetryableOutboxDelivery = (entry: { readonly delivery: string; readonly errorCode?: string | undefined }): boolean =>
    entry.delivery === "unknown" ||
    (entry.delivery === "unsent" && (!entry.errorCode || entry.errorCode === "not_delivered")) ||
    (entry.delivery === "rejected" && entry.errorCode === "rate_limited");
  const cardQueue = interactionQueue();
  let identity: string | undefined;
  let lastAccountMe: string | undefined;
  let revisionId = 0;
  let disposed = false;
  let selectionRevision = 0;
  let agentCheck = 0;
  let starWrites: Promise<unknown> = Promise.resolve();
  let reminderWrites: Promise<unknown> = Promise.resolve();
  let lastCompletedSyncAt = 0;
  let pendingWorkFailed = false;
  let localStore: DemosLocalStore | undefined;
  let turnCache: TurnCachePort | undefined;
  let initialBotHint: string | undefined;
  let probedRosterReply: { readonly scope: string; readonly revision: string; readonly state: string } | undefined;
  let pendingTurnCacheJobs:
    | { readonly revision: number; readonly cache: TurnCachePort; readonly promise: Promise<readonly CachedJobMeta[]> }
    | undefined;
  const inFlightRefreshes = new Map<
    string,
    {
      readonly revision: number;
      readonly check: number;
      readonly token: symbol;
      readonly callers: Set<() => boolean>;
      readonly promise: Promise<DemosTaskDetail | undefined>;
    }
  >();
  const loadingBotTokens = new Map<string, Set<symbol>>();
  const loadingJobTokens = new Map<string, Set<symbol>>();
  const pendingPrefetches = new Set<string>();
  const prefetchedJobs = new Set<string>();
  let prefetchGeneration = 0;
  const clearPrefetchState = () => {
    prefetchGeneration++;
    pendingPrefetches.clear();
    prefetchedJobs.clear();
  };
  const turnStore = createTurnStore({ ...(ctx.clock.pause ? { pause: ctx.clock.pause } : {}) });
  const inFlightAfterEntryId = new Map<string, number>();
  const staleApprovalSync = new Map<string, { readonly callId: string; readonly entrySeq: number }>();
  const findPendingDeviceWorkForSync = (
    task: DemosTaskDetail | undefined,
  ): { readonly callId: string; readonly entrySeq: number } | undefined => {
    if (!task) return undefined;
    if (task.pending && !task.question && task.pending.tool !== "ask_owner") {
      const entrySeq =
        task.entries?.findLast((e) => e.kind === "approval" && e.callId === task.pending?.callId)?.entryId ?? entryCursor(task);
      return { callId: task.pending.callId, entrySeq };
    }
    const entries = task.entries;
    if (!entries?.length) return undefined;
    const resolved = new Set<string>();
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (!entry) continue;
      if (entry.kind === "user") break;
      if (entry.kind !== "approval" || !entry.data) continue;
      const data = parseEventJson(entry.data);
      const tool = typeof data?.tool === "string" ? data.tool : (entry.tool ?? "");
      if (!tool || tool === "ask_owner") continue;
      const callId = typeof data?.callId === "string" ? data.callId : (entry.callId ?? "");
      if (!callId) continue;
      if (typeof data?.status === "string" && data.status !== "pending") {
        resolved.add(callId);
        continue;
      }
      if (data?.phase === "req" && data.status === "pending" && !resolved.has(callId)) {
        return { callId, entrySeq: entry.entryId };
      }
    }
    return undefined;
  };
  const fallbackDeletedStore = new Map<string, string>();

  const deletedStorageKey = (cityDid: string, me: string): string => `demos.deleted.${hashCommandInput({ cityDid, me })}`;
  const lastActiveBotStorageKey = (cityDid: string, me: string): string => `demos.active-bot.${hashCommandInput({ cityDid, me })}`;

  const readLastActiveBot = (cityDid: string, me: string): string | undefined => {
    const raw = localStore?.read(lastActiveBotStorageKey(cityDid, me))?.trim();
    if (!raw) return undefined;
    return raw === "pol" ? "demos" : raw;
  };

  const writeLastActiveBot = (cityDid: string, me: string, botId: string | undefined): void => {
    const key = lastActiveBotStorageKey(cityDid, me);
    const clean = botId?.trim();
    if (!clean) {
      localStore?.remove(key);
      return;
    }
    localStore?.write(key, clean === "pol" ? "demos" : clean);
  };

  const boundDeletedMap = (entries: Iterable<readonly [string, number]>): Map<string, number> => {
    const sorted = [...entries]
      .filter(([job, at]) => job.trim() !== "" && typeof at === "number" && Number.isFinite(at))
      .map(([job, at]) => [job.trim(), at] as const)
      .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
      .slice(-MAX_DELETED_TASKS_ITEMS);
    return new Map(sorted);
  };

  const readDeletedJobs = (cityDid: string, me: string): Map<string, number> => {
    const key = deletedStorageKey(cityDid, me);
    const raw = localStore?.read(key) ?? fallbackDeletedStore.get(key) ?? null;
    if (!raw) return new Map();
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isPlainRecord(parsed)) return new Map();
      return boundDeletedMap(Object.entries(parsed).map(([job, at]) => [job, Number(at)] as const));
    } catch {
      return new Map();
    }
  };

  const writeDeletedJobs = (cityDid: string, me: string, deleted: ReadonlyMap<string, number>): void => {
    const key = deletedStorageKey(cityDid, me);
    if (deleted.size === 0) {
      fallbackDeletedStore.delete(key);
      localStore?.remove(key);
      return;
    }
    const payload = JSON.stringify(Object.fromEntries(deleted));
    fallbackDeletedStore.set(key, payload);
    localStore?.write(key, payload);
  };
  const pendingTurns = new Map<string, { sent: number; acceptedMs: number; after: number; seq?: number }>();
  const rememberTurn = (job: string, sent: number, after: number) => {
    pendingTurns.set(job, { sent, after, acceptedMs: Math.round(performance.now() - sent) });
    if (pendingTurns.size > MAX_CACHED_TASKS_ITEMS) pendingTurns.delete(pendingTurns.keys().next().value ?? "");
  };
  const subscriptions = taskSubscriptions(ctx, {
    onEcho: async (frame, newEntries) => {
      const cityDid = ctx.city.source.getSnapshot().did;
      const threadId = frame.kind === "get" ? frame.snapshot.thread.threadId : frame.snapshot.threadId;
      const existing = localState.getSnapshot().byJob.get(threadId);
      const owner =
        frame.kind === "get"
          ? frame.snapshot.thread.ownerDid
          : (frame.snapshot.thread?.ownerDid ?? existing?.owner ?? ctx.city.source.getSnapshot().me);
      if (!cityDid || !owner) return;
      const rawState = frame.kind === "get" ? frame.snapshot.thread.state : frame.snapshot.state;
      const mappedState = mapThreadState(rawState);
      const exec = executionForJobState(mappedState);
      const receipt = { job: threadId, state: mappedState };
      const botId = frame.kind === "get" ? frame.snapshot.thread.botId : (frame.snapshot.thread?.botId ?? existing?.bot);
      const botScope = botId ? formatOutboxScope(cityDid, owner, `bot:${botId}`) : undefined;
      const jobScope = formatOutboxScope(cityDid, owner, `job:${threadId}`);
      const seenReqIds = new Set<string>();
      for (const entry of newEntries) {
        if (typeof entry.requestId === "string" && entry.requestId !== "") seenReqIds.add(entry.requestId);
      }
      if (frame.kind === "get") {
        for (const item of frame.snapshot.queued) {
          if (typeof item.requestId === "string" && item.requestId !== "") seenReqIds.add(item.requestId);
        }
      }
      for (const reqId of seenReqIds) {
        inFlightAfterEntryId.delete(reqId);
        if (botScope) {
          clearPendingTracking(botScope, reqId);
          await outbox.observeEcho(botScope, reqId, exec, receipt);
        }
        clearPendingTracking(jobScope, reqId);
        await outbox.observeEcho(jobScope, reqId, exec, receipt);
      }
    },
  });
  let pluginsLoadedBus: DemosCtx["commandBus"];
  let pluginsLoadedRevision = -1;
  let pluginsInFlight: Promise<readonly AppCommandSummary[]> | undefined;
  const childReports = new Map<string, string>();
  const jobGrants = new Map<string, { readonly plugins?: readonly string[] }>();
  const changedTask = (): ActionOutcome<never> => ({
    ok: false,
    error: { code: "invalid", retryable: false, messageKey: "This task has changed. Open it again." },
  });
  const changedGrants = (): ActionOutcome<never> => ({
    ok: false,
    error: { code: "forbidden", retryable: true, messageKey: "Connected apps changed. Try again." },
  });

  const requireMember = ():
    | {
        readonly ok: true;
        readonly me: string;
        readonly cityDid: string;
        readonly canManageCity: boolean;
        readonly canUseAssistant: boolean;
        readonly closed: boolean;
      }
    | { readonly ok: false; readonly outcome: ActionOutcome<never> } => {
    const view = ctx.city.source.getSnapshot();
    const me = view.me ?? "";
    const cityDid = view.did;
    if (!me || !cityDid) {
      return { ok: false, outcome: signInRequiredOutcome() };
    }
    const canManageCity = view.holders.coordinator.includes(me);
    const canUseAssistant = hasPersonalAccess(cityDid, me, canManageCity, localState.getSnapshot());
    if (!canUseAssistant) return { ok: false, outcome: coordinatorForbiddenOutcome() };
    return { ok: true, me, cityDid, canManageCity, canUseAssistant, closed: view.closed !== undefined };
  };

  const requireCoordinator = (
    messageKey?: string,
  ):
    | { readonly ok: true; readonly me: string; readonly cityDid: string; readonly closed: boolean }
    | { readonly ok: false; readonly outcome: ActionOutcome<never> } => {
    const auth = requireMember();
    if (!auth.ok) return auth;
    if (!auth.canManageCity) {
      return { ok: false, outcome: coordinatorForbiddenOutcome(messageKey) };
    }
    return { ok: true, me: auth.me, cityDid: auth.cityDid, closed: auth.closed };
  };

  const resolveScopeOwner = (): { readonly ok: true; readonly owner: string; readonly scope: DemosScope } | { readonly ok: false } => {
    const auth = requireMember();
    if (!auth.ok) return { ok: false };
    return { ok: true, scope: "self", owner: auth.me };
  };

  const resolveCityOwner = ():
    | { readonly ok: true; readonly cityDid: string; readonly canManageCity: boolean }
    | { readonly ok: false } => {
    const auth = requireMember();
    if (!auth.ok) return { ok: false };
    return { ok: true, cityDid: auth.cityDid, canManageCity: auth.canManageCity };
  };

  const updateLocal = (
    patch: Partial<LocalDemosState> & {
      readonly clearError?: boolean;
      readonly clearActiveJob?: boolean;
      readonly clearActiveBot?: boolean;
      readonly clearManagedTelegramBotUsername?: boolean;
    },
  ): void => {
    const cur = localState.getSnapshot();
    if (patch.activeBotId !== undefined || patch.activeJobId !== undefined || patch.clearActiveBot || patch.clearActiveJob) {
      selectionRevision += 1;
    }
    const { clearError, clearActiveJob, clearActiveBot, clearManagedTelegramBotUsername, ...fields } = patch;
    const next = { ...cur, ...fields };
    if (clearManagedTelegramBotUsername) delete next.managedTelegramBotUsername;
    if (clearError) delete next.error;
    if (clearActiveJob) delete next.activeJobId;
    if (clearActiveBot) delete next.activeBotId;
    if (
      patch.byJob ||
      patch.deletedJobs ||
      patch.personalBots ||
      patch.hiddenBots ||
      patch.deviceRemovals ||
      next.activeJobId !== cur.activeJobId ||
      patch.hydrated
    )
      next.searchRevision++;
    localState.set(next);
  };

  const claimLoading = (
    tokensMap: Map<string, Set<symbol>>,
    key: string,
    field: "loadingBots" | "loadingJobs",
    commit = true,
  ): { readonly release: () => void; readonly nextSet?: ReadonlySet<string> } => {
    if (disposed || !key) return { release: () => {} };
    const token = Symbol();
    let set = tokensMap.get(key);
    const wasEmpty = !set || set.size === 0;
    if (!set) {
      set = new Set();
      tokensMap.set(key, set);
    }
    set.add(token);
    let nextSet: Set<string> | undefined;
    if (wasEmpty) {
      const cur = localState.getSnapshot()[field];
      if (!cur.has(key)) {
        nextSet = new Set(cur);
        nextSet.add(key);
        if (commit) updateLocal({ [field]: nextSet });
      }
    }
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const currentSet = tokensMap.get(key);
      if (!currentSet || !currentSet.delete(token)) return;
      if (currentSet.size === 0) {
        tokensMap.delete(key);
        if (!disposed) {
          const cur = localState.getSnapshot()[field];
          if (cur.has(key)) {
            const next = new Set(cur);
            next.delete(key);
            updateLocal({ [field]: next });
          }
        }
      }
    };
    return { release, ...(nextSet ? { nextSet } : {}) };
  };

  const beginLoadingJob = (job: string): (() => void) => claimLoading(loadingJobTokens, job, "loadingJobs", true).release;

  const resolveDefaultMainBot = (
    bots: readonly DemosBot[],
    mainId: string,
    pinnedBots: readonly string[],
    hiddenBots: readonly string[],
    botOrder: readonly string[],
  ): DemosBot | undefined => {
    const defaultVisible =
      bots.length > 0 ? projectDockSidebarBots({ bots, pinnedBots, hiddenBots, botOrder, activeBotId: "" }).visible[0] : undefined;
    return bots.find((bot) => bot.id === mainId) ?? defaultVisible ?? bots[0];
  };

  const isTaskHydrated = (task: DemosTaskDetail | undefined): boolean =>
    Boolean(task && !task.summaryOnly && ((task.entries?.length ?? 0) > 0 || task.deliverables.length > 0 || task.text !== undefined));

  const findKnownBotJob = (owner: string, botId: string): string | undefined => {
    const cur = localState.getSnapshot();
    const candidates = [...cur.byJob.values()]
      .filter(
        (t) =>
          t.bot === botId &&
          t.owner === owner &&
          t.scope === "self" &&
          !cur.deletedJobs.has(t.job) &&
          (t.summaryOnly || inChat(t) !== false),
      )
      .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || a.job.localeCompare(b.job));
    const hydratedHit = candidates.find((t) => !t.summaryOnly);
    if (hydratedHit) return hydratedHit.job;
    if (candidates[0]) return candidates[0].job;
    const statusJob = cur.botStatuses.get(memoryScope(owner, botId))?.job;
    return statusJob && !cur.deletedJobs.has(statusJob) ? statusJob : undefined;
  };

  const mergePluginSummaries = (fetched: readonly AppCommandSummary[]): void => {
    if (fetched.length === 0 || disposed) return;
    const mergedMap = new Map(localState.getSnapshot().plugins.map((p) => [p.app, p]));
    for (const item of fetched) mergedMap.set(item.app, item);
    updateLocal({ plugins: [...mergedMap.values()].sort((a, b) => a.app.localeCompare(b.app)) });
  };

  const recordLocalReceiptInState = (receipt: DemosReceipt): void => {
    const auth = requireMember();
    if (!auth.ok || auth.me !== receipt.by || receipt.scope !== "self") return;
    const next = new Map(localState.getSnapshot().localReceipts);
    next.set(receipt.key, receipt);
    updateLocal({ localReceipts: next });
  };

  const ensureDeliverablePluginsDescribed = async (deliverables: readonly DemosDeliverable[]): Promise<void> => {
    const fetched = await fetchMissingDeliverablePluginSummaries(ctx.commandBus, localState.getSnapshot().plugins, deliverables);
    mergePluginSummaries(fetched);
  };

  const listPlugins = async (): Promise<readonly AppCommandSummary[]> => {
    const revision = revisionId;
    if (!requireMember().ok) return [];
    const bus = ctx.commandBus;
    if (!bus) {
      pluginsLoadedBus = bus;
      pluginsLoadedRevision = revision;
      return localState.getSnapshot().plugins;
    }
    const run = (async () => {
      const listed = await bus.listApps().catch(() => [] as readonly AppCommandSummary[]);
      if (revision !== revisionId) return [];
      const filtered = listed.filter((entry) => !SYSTEM_PLUGIN_APPS.has(entry.app));
      if (!disposed) {
        pluginsLoadedBus = bus;
        pluginsLoadedRevision = revision;
        const prevKey = localState
          .getSnapshot()
          .plugins.map((entry) => entry.app)
          .sort()
          .join(",");
        const nextKey = filtered
          .map((entry) => entry.app)
          .sort()
          .join(",");
        if (prevKey !== "" && prevKey !== nextKey) {
          invalidatePluginSchemaCache(bus);
        }
        updateLocal({ plugins: filtered });
      }
      return filtered;
    })();
    pluginsInFlight = run;
    try {
      return await run;
    } finally {
      if (pluginsInFlight === run) pluginsInFlight = undefined;
    }
  };

  const ensurePluginsLoaded = async (force = false): Promise<readonly AppCommandSummary[]> => {
    if (!force && pluginsLoadedBus === ctx.commandBus && pluginsLoadedRevision === revisionId) {
      return localState.getSnapshot().plugins;
    }
    if (!force && pluginsInFlight) return pluginsInFlight;
    return listPlugins();
  };

  const allTasks = () => visibleTasks(localState.getSnapshot(), state.getSnapshot().me);
  const upsertTask = async (task: DemosTaskDetail, _persist = true): Promise<void> => {
    const auth = requireMember();
    if (!auth.ok || task.scope !== "self" || task.owner !== auth.me) return;
    const cur = localState.getSnapshot();
    if (cur.deletedJobs.has(task.job)) return;
    const nextMap = new Map(cur.byJob);
    nextMap.set(task.job, task);
    if (nextMap.size > MAX_CACHED_TASKS_ITEMS) {
      const sorted = [...nextMap.values()].sort(
        (a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || a.job.localeCompare(b.job),
      );
      nextMap.clear();
      for (const item of sorted.slice(0, MAX_CACHED_TASKS_ITEMS)) {
        nextMap.set(item.job, item);
      }
    }
    const statusKey = memoryScope(task.owner, task.bot);
    const status = cur.botStatuses.get(statusKey);
    const prevTask = cur.byJob.get(task.job);
    const coarseStatusChanged =
      status?.job === task.job &&
      (status.state !== task.state ||
        (task.unread !== undefined && status.unread !== task.unread) ||
        prevTask?.ask !== task.ask ||
        prevTask?.error !== task.error);
    const updatedStatus = coarseStatusChanged
      ? new Map(cur.botStatuses).set(statusKey, {
          ...status,
          state: task.state,
          ...(task.unread !== undefined ? { unread: task.unread } : {}),
          updatedAt: task.updatedAt,
        })
      : undefined;
    updateLocal({
      byJob: nextMap,
      ...(updatedStatus ? { botStatuses: updatedStatus } : {}),
    });
    void ensureDeliverablePluginsDescribed(task.deliverables);
  };

  const rosterSync = createRosterSync(
    ctx,
    ({ cityDid, me }) => {
      const auth = requireMember();
      const local = localState.getSnapshot();
      if (disposed || !auth.ok || auth.closed || !local.hydrated || cityDid !== auth.cityDid || me !== auth.me) return;
      return {
        profiles: local.personalBots.get(personalBotScopeKey(cityDid, me)) ?? new Map<string, DemosPersonalBotRecord>(),
        roster: local.roster,
        primary: state.getSnapshot().mainBot,
      };
    },
    ({ cityDid, me }, { profiles, roster }) => {
      const prevBotId = state.getSnapshot().activeBot.id;
      const local = localState.getSnapshot();
      const personalBots = new Map(local.personalBots).set(personalBotScopeKey(cityDid, me), profiles);
      const removed = Boolean(local.activeBotId && profiles.get(local.activeBotId)?.removed);
      updateLocal({ personalBots, roster, ...(removed ? { clearActiveBot: true, clearActiveJob: true } : {}) });
      const nextBotId = state.getSnapshot().activeBot.id;
      if (nextBotId !== prevBotId && (!local.activeBotId || removed)) {
        const curAfter = localState.getSnapshot();
        const activeJobBot = curAfter.activeJobId !== undefined ? curAfter.byJob.get(curAfter.activeJobId)?.bot : undefined;
        const known = findKnownBotJob(me, nextBotId);
        const agent = ctx["svc.demos"];
        if (known) {
          const existing = curAfter.byJob.get(known);
          if (isTaskHydrated(existing)) {
            updateLocal({ activeJobId: known });
          } else {
            const botClaim = agent ? claimLoading(loadingBotTokens, nextBotId, "loadingBots", false) : undefined;
            const jobClaim = agent ? claimLoading(loadingJobTokens, known, "loadingJobs", false) : undefined;
            updateLocal({
              activeJobId: known,
              ...(botClaim?.nextSet ? { loadingBots: botClaim.nextSet } : {}),
              ...(jobClaim?.nextSet ? { loadingJobs: jobClaim.nextSet } : {}),
            });
            if (agent) {
              const stillSelected = () => !disposed && state.getSnapshot().activeBot.id === nextBotId;
              void refreshTask(agent, known, stillSelected)
                .then((opened) => {
                  if (stillSelected() && opened?.bot === nextBotId && opened.owner === me && inChat(opened) !== false) {
                    updateLocal({ activeJobId: opened.job });
                  }
                })
                .finally(() => {
                  jobClaim?.release();
                  botClaim?.release();
                });
            }
          }
        } else {
          const botClaim = agent ? claimLoading(loadingBotTokens, nextBotId, "loadingBots", false) : undefined;
          if (curAfter.activeJobId !== undefined && activeJobBot !== nextBotId) {
            updateLocal({
              clearActiveJob: true,
              ...(botClaim?.nextSet ? { loadingBots: botClaim.nextSet } : {}),
            });
          } else if (botClaim?.nextSet) {
            updateLocal({ loadingBots: botClaim.nextSet });
          }
          if (agent) {
            const stillSelected = () => !disposed && state.getSnapshot().activeBot.id === nextBotId;
            void syncBotHomeRef(nextBotId, false, stillSelected)
              .then(async (homeJob) => {
                if (!stillSelected() || !homeJob || localState.getSnapshot().deletedJobs.has(homeJob)) return;
                const opened = await refreshTask(agent, homeJob, stillSelected);
                if (stillSelected() && opened?.bot === nextBotId && opened.owner === me && inChat(opened) !== false) {
                  updateLocal({ activeJobId: opened.job });
                }
              })
              .finally(() => {
                botClaim?.release();
              });
          }
        }
      }
    },
  );

  const startTurnCacheJobsLoad = (cache: TurnCachePort, cityDid: string, revision: number): Promise<readonly CachedJobMeta[]> => {
    if (pendingTurnCacheJobs && pendingTurnCacheJobs.revision === revision && pendingTurnCacheJobs.cache === cache) {
      return pendingTurnCacheJobs.promise;
    }
    const promise = cache.loadJobs(cityDid).catch(() => []);
    pendingTurnCacheJobs = { revision, cache, promise };
    return promise;
  };

  const loadCachedTaskDetail = async (
    cache: TurnCachePort,
    cityDid: string,
    meta: CachedJobMeta,
    revision: number,
  ): Promise<DemosTaskDetail | undefined> => {
    const entries = await cache.loadLatestEntries(cityDid, meta.job, meta.conversationId, 50).catch(() => []);
    if (disposed || revision !== revisionId) return undefined;
    const cur = localState.getSnapshot();
    if (cur.deletedJobs.has(meta.job)) return undefined;
    const existing = cur.byJob.get(meta.job);
    if (existing && !existing.summaryOnly) return undefined;
    const { cityDid: _city, ...rest } = meta;
    const hasMoreBefore = Boolean(meta.hasMoreBefore);
    const beforeEntryId = hasMoreBefore ? entries[0]?.entryId : undefined;
    const detail: DemosTaskDetail = {
      ...rest,
      revision: entries.at(-1)?.entryId ?? 0,
      ...(hasMoreBefore ? { hasMoreBefore: true } : {}),
      ...(beforeEntryId !== undefined ? { beforeEntryId } : {}),
      entries,
      events: [],
    };
    const syntheticView: WireWindowLike = {
      ...(detail.conversationId !== undefined ? { conversationId: detail.conversationId } : {}),
      revision: detail.revision ?? 0,
      entries,
      ...(beforeEntryId !== undefined ? { beforeEntryId } : {}),
      hasMoreBefore,
      ...(detail.pending ? { pending: detail.pending } : {}),
      ...(detail.question ? { question: detail.question } : {}),
    };
    turnStore.applyView({
      job: detail.job,
      view: syntheticView,
      candidate: detail,
      replaceEntries: true,
      immediateLive: true,
    });
    return detail;
  };

  const hydrateActiveCacheJob = async (params: {
    readonly cache: TurnCachePort;
    readonly cityDid: string;
    readonly me: string;
    readonly revision: number;
    readonly targetBot: string;
    readonly deletedJobs: ReadonlyMap<string, number>;
    readonly existingByJob: ReadonlyMap<string, DemosTaskDetail>;
  }): Promise<
    | {
        readonly activeDetail?: DemosTaskDetail;
        readonly activeJobId?: string;
        readonly remaining: readonly CachedJobMeta[];
        readonly remainingBots: ReadonlySet<string>;
      }
    | undefined
  > => {
    const { cache, cityDid, me, revision, targetBot, deletedJobs, existingByJob } = params;
    const cachedJobs = await startTurnCacheJobsLoad(cache, cityDid, revision);
    if (disposed || revision !== revisionId) return undefined;
    const eligible = cachedJobs.filter((meta) => meta.owner === me && meta.scope === "self" && !deletedJobs.has(meta.job));
    if (eligible.length === 0) return { remaining: [], remainingBots: new Set() };
    const activeMeta = eligible.find((meta) => meta.bot === targetBot && meta.inChat !== false);
    let activeDetail: DemosTaskDetail | undefined;
    let activeJobId: string | undefined;
    let activeHydrated = false;
    if (activeMeta) {
      const existing = existingByJob.get(activeMeta.job);
      if (existing && !existing.summaryOnly) {
        activeJobId = activeMeta.job;
        activeHydrated = true;
      } else {
        const detail = await loadCachedTaskDetail(cache, cityDid, activeMeta, revision);
        if (disposed || revision !== revisionId) return undefined;
        if (detail) {
          activeDetail = detail;
          if (inChat(detail) !== false) activeJobId = detail.job;
          activeHydrated = true;
        }
      }
    }
    const remaining = eligible.filter((meta) => meta.job !== activeMeta?.job);
    const remainingBots = new Set(remaining.map((meta) => meta.bot));
    if (activeHydrated) remainingBots.delete(targetBot);
    return {
      ...(activeDetail ? { activeDetail } : {}),
      ...(activeJobId !== undefined ? { activeJobId } : {}),
      remaining,
      remainingBots,
    };
  };

  const hydrateRemainingCacheJobs = async (
    cache: TurnCachePort,
    cityDid: string,
    me: string,
    revision: number,
    remaining: readonly CachedJobMeta[],
  ): Promise<void> => {
    try {
      for (let i = 0; i < remaining.length; i += CACHE_HYDRATE_CONCURRENCY_ITEMS) {
        if (disposed || revision !== revisionId) return;
        const batch = remaining.slice(i, i + CACHE_HYDRATE_CONCURRENCY_ITEMS);
        const loaded = (
          await Promise.all(
            batch.map(async (meta) => {
              if (disposed || revision !== revisionId) return undefined;
              const cur = localState.getSnapshot();
              if (cur.deletedJobs.has(meta.job)) return undefined;
              const existing = cur.byJob.get(meta.job);
              if (existing && !existing.summaryOnly) return undefined;
              return loadCachedTaskDetail(cache, cityDid, meta, revision);
            }),
          )
        ).filter((item): item is DemosTaskDetail => item !== undefined);
        if (disposed || revision !== revisionId) return;
        const stillPendingBots = new Set(remaining.slice(i + CACHE_HYDRATE_CONCURRENCY_ITEMS).map((m) => m.bot));
        const cur = localState.getSnapshot();
        const nextMap = new Map(cur.byJob);
        let inserted = false;
        for (const item of loaded) {
          if (cur.deletedJobs.has(item.job)) continue;
          const prev = nextMap.get(item.job);
          if (prev && !prev.summaryOnly) continue;
          nextMap.set(item.job, item);
          inserted = true;
        }
        const preferredBot = cur.activeBotId ?? state.getSnapshot().activeBot.id;
        const nextActiveJob =
          inserted && cur.activeJobId === undefined
            ? [...nextMap.values()]
                .filter((t) => t.bot === preferredBot && t.owner === me && inChat(t) !== false)
                .sort((a, b) => b.updatedAt - a.updatedAt)[0]?.job
            : undefined;
        if (inserted || cur.hydratingCacheBots.size !== stillPendingBots.size) {
          updateLocal({
            ...(inserted ? { byJob: nextMap } : {}),
            ...(nextActiveJob !== undefined ? { activeJobId: nextActiveJob } : {}),
            hydratingCacheBots: stillPendingBots,
          });
        }
        for (const item of loaded) {
          void ensureDeliverablePluginsDescribed(item.deliverables);
        }
      }
    } finally {
      if (!disposed && revision === revisionId && localState.getSnapshot().hydratingCacheBots.size > 0) {
        updateLocal({ hydratingCacheBots: new Set() });
      }
    }
  };

  const hydrateFromTurnCache = async (cityDid: string, me: string, revision: number): Promise<void> => {
    const cache = turnCache;
    if (!cache || disposed || revision !== revisionId) return;
    updateLocal({ turnCacheHydrating: true });
    let clearedHydrating = false;
    try {
      const curBefore = localState.getSnapshot();
      const targetBot = curBefore.activeBotId ?? state.getSnapshot().activeBot.id;
      const result = await hydrateActiveCacheJob({
        cache,
        cityDid,
        me,
        revision,
        targetBot,
        deletedJobs: curBefore.deletedJobs,
        existingByJob: curBefore.byJob,
      });
      if (!result || disposed || revision !== revisionId) return;
      const cur = localState.getSnapshot();
      const nextMap = new Map(cur.byJob);
      let inserted = false;
      if (result.activeDetail && !cur.deletedJobs.has(result.activeDetail.job)) {
        const prev = nextMap.get(result.activeDetail.job);
        if (!(prev && !prev.summaryOnly)) {
          nextMap.set(result.activeDetail.job, result.activeDetail);
          inserted = true;
        }
      }
      const curTargetBot = cur.activeBotId ?? state.getSnapshot().activeBot.id;
      const nextActiveJob =
        cur.activeJobId === undefined && curTargetBot === targetBot && result.activeJobId !== undefined ? result.activeJobId : undefined;
      updateLocal({
        turnCacheHydrating: false,
        hydratingCacheBots: result.remainingBots,
        ...(inserted ? { byJob: nextMap } : {}),
        ...(nextActiveJob !== undefined ? { activeJobId: nextActiveJob } : {}),
      });
      clearedHydrating = true;
      if (result.activeDetail) void ensureDeliverablePluginsDescribed(result.activeDetail.deliverables);
      if (result.remaining.length > 0) {
        void hydrateRemainingCacheJobs(cache, cityDid, me, revision, result.remaining);
      }
    } finally {
      if (!clearedHydrating && !disposed && revision === revisionId && localState.getSnapshot().turnCacheHydrating) {
        updateLocal({ turnCacheHydrating: false });
      }
    }
  };

  const loadLocalState = async (cityDid: string, me: string, revision: number): Promise<void> => {
    if (turnCache) void startTurnCacheJobsLoad(turnCache, cityDid, revision);
    const [localReceiptRows, connectorRows, deviceBotRows] = await Promise.all([
      ctx.data.read(LOCAL_RECEIPTS_STORE_TYPE).catch(() => []),
      ctx.data.read(CONNECTORS_STORE_TYPE).catch(() => []),
      ctx.data.read(DEVICE_BOTS).catch(() => []),
    ]);
    if (disposed || revision !== revisionId) return;
    const migrationWrites: Promise<unknown>[] = [];
    const stars = new Map<string, readonly string[]>();
    for (const { key, value } of connectorRows) {
      if (key.startsWith(LIBRARY_KEY_PREFIX)) stars.set(key, readStars(value.items));
    }
    const legacyPolLibraryKey = libraryKey(cityDid, me, "pol");
    const demosLibraryKey = libraryKey(cityDid, me, "demos");
    const legacyPolStars = stars.get(legacyPolLibraryKey);
    if (legacyPolStars) {
      stars.delete(legacyPolLibraryKey);
      if (!stars.has(demosLibraryKey)) {
        stars.set(demosLibraryKey, legacyPolStars);
        migrationWrites.push(ctx.data.write(CONNECTORS_STORE_TYPE, demosLibraryKey, { items: [...legacyPolStars] }));
      }
      migrationWrites.push(ctx.data.remove(CONNECTORS_STORE_TYPE, legacyPolLibraryKey));
    }
    const cur = localState.getSnapshot();

    const storedDeleted = readDeletedJobs(cityDid, me);
    const mergedDeletedMap = new Map(storedDeleted);
    for (const [job, at] of cur.deletedJobs) {
      mergedDeletedMap.set(job, Math.max(mergedDeletedMap.get(job) ?? 0, at));
    }
    const nextDeleted = boundDeletedMap(mergedDeletedMap.entries());

    const nextTasks = new Map(cur.byJob);
    for (const job of nextDeleted.keys()) nextTasks.delete(job);

    const nextLocalReceipts = new Map(cur.localReceipts);
    const outboxScopes = new Set<string>();
    const scopePrefix = `${cityDid}:${me}:`;
    for (const row of localReceiptRows) {
      if (typeof row.value.scope === "string" && row.value.scope.startsWith(scopePrefix)) {
        outboxScopes.add(row.value.scope);
        continue;
      }
      if (!currentHistory(row.value, cityDid)) continue;
      const parsed = parseStoredLocalReceipt(row.key, row.value);
      if (parsed && parsed.by === me && parsed.scope === "self") {
        const normalized = parsed.bot === "pol" ? { ...parsed, bot: "demos" } : parsed;
        if (!nextLocalReceipts.has(normalized.key)) {
          nextLocalReceipts.set(normalized.key, normalized);
        }
      }
    }
    if (outboxScopes.size > 0) {
      await Promise.all([...outboxScopes].map((s) => outbox.loadScope(s)));
      if (disposed || revision !== revisionId) return;
    }
    const nextRoutines = new Map(cur.routines);

    const reminders = new Map<string, EventReminderSettings>();
    for (const row of connectorRows) {
      if (row.key.startsWith(REMINDERS_PREFIX) && eventReminderSettings.is(row.value))
        reminders.set(row.key, { focus: row.value.focus, topic: row.value.topic });
    }
    const roster = connectorRows.find((row) => row.key === `roster.${prefsKey(cityDid, me)}`)?.value;
    const rawGroups = isPlainRecord(roster?.groups) ? roster.groups : {};
    let migratedRosterPrefs = false;
    const groups: Record<string, string> = {};
    for (const [id, name] of Object.entries(rawGroups)) {
      if (typeof name !== "string" || !name.trim() || name.length > 48) continue;
      if (id === "pol") {
        migratedRosterPrefs = true;
        if (!Object.hasOwn(rawGroups, "demos")) groups.demos = name;
      } else {
        groups[id] = name;
      }
    }
    const rawMain = typeof roster?.main === "string" ? roster.main : "";
    const loadedMain = rawMain === "pol" ? "demos" : rawMain;
    if (rawMain === "pol") migratedRosterPrefs = true;
    if (migratedRosterPrefs) {
      migrationWrites.push(rosterSync.saveSelection({ cityDid, me }, { main: loadedMain, groups }));
    }

    const migrateBotList = (list: readonly unknown[]): { readonly ids: readonly string[]; readonly migrated: boolean } => {
      let migrated = false;
      const mapped = list.map((item) => {
        if (typeof item === "string" && item.trim() === "pol") {
          migrated = true;
          return "demos";
        }
        return item;
      });
      return { ids: cleanBotIdList(mapped), migrated };
    };
    const savedConnectors = connectorRows.find((r) => r.key === prefsKey(cityDid, me))?.value;
    const loadedDisabledPlugins =
      savedConnectors && Array.isArray(savedConnectors.disabledPlugins)
        ? cleanPluginsList(savedConnectors.disabledPlugins)
        : cur.disabledPlugins;
    const pinnedRes = savedConnectors && Array.isArray(savedConnectors.pinnedBots) ? migrateBotList(savedConnectors.pinnedBots) : undefined;
    const hiddenRes = savedConnectors && Array.isArray(savedConnectors.hiddenBots) ? migrateBotList(savedConnectors.hiddenBots) : undefined;
    const unreadRes = savedConnectors && Array.isArray(savedConnectors.unreadBots) ? migrateBotList(savedConnectors.unreadBots) : undefined;
    const orderRes = savedConnectors && Array.isArray(savedConnectors.botOrder) ? migrateBotList(savedConnectors.botOrder) : undefined;
    const loadedPinnedBots = pinnedRes ? pinnedRes.ids : cur.pinnedBots;
    const loadedHiddenBots = hiddenRes ? hiddenRes.ids : cur.hiddenBots;
    const loadedUnreadBots = unreadRes ? unreadRes.ids : cur.unreadBots;
    const loadedBotOrder = orderRes ? orderRes.ids : cur.botOrder;
    if (pinnedRes?.migrated || hiddenRes?.migrated || unreadRes?.migrated || orderRes?.migrated) {
      migrationWrites.push(
        ctx.data.write(CONNECTORS_STORE_TYPE, prefsKey(cityDid, me), {
          webEnabled: savedConnectors?.webEnabled !== false,
          disabledPlugins: [...loadedDisabledPlugins],
          pinnedBots: [...loadedPinnedBots],
          hiddenBots: [...loadedHiddenBots],
          unreadBots: [...loadedUnreadBots],
          botOrder: [...loadedBotOrder],
        }),
      );
    }
    const parsedApprovals = parseApprovalGrants(connectorRows.find((r) => r.key === approvalsKey(cityDid, me))?.value);
    const loadedApprovalGrants = parsedApprovals.grants;
    if (parsedApprovals.migrated) {
      migrationWrites.push(
        ctx.data.write(CONNECTORS_STORE_TYPE, approvalsKey(cityDid, me), {
          items: loadedApprovalGrants.map((item) => ({
            id: item.id,
            kind: item.kind,
            target: item.target,
            fingerprint: item.fingerprint,
            scope: item.scope,
            botId: item.botId,
            ...(item.roomId ? { roomId: item.roomId } : {}),
            createdAt: item.createdAt,
          })),
        }),
      );
    }

    rosterSync.load({ cityDid, me }, deviceBotRows);
    const nextDeviceRemovals = new Set<string>();
    const shortTextBots = new Set<string>();
    const nextPersonalBots = new Map<string, Map<string, DemosPersonalBotRecord>>();
    const scopeKey = personalBotScopeKey(cityDid, me);
    const legacyPolBotKey = personalBotKey(cityDid, me, "pol");
    const legacyPolShortKey = shortTextKey(cityDid, me, "pol");
    const demosShortKey = shortTextKey(cityDid, me, "demos");
    const legacyPolRemovalKey = botRemovalKey(cityDid, me, "pol");
    const demosRemovalKey = botRemovalKey(cityDid, me, "demos");
    for (const row of deviceBotRows) {
      if (row.key.startsWith("short-texts.")) {
        const bot = row.value.bot;
        if (typeof bot === "string" && row.key === shortTextKey(cityDid, me, bot)) {
          if (bot === "pol") {
            shortTextBots.add("demos");
            migrationWrites.push(ctx.data.write(DEVICE_BOTS, demosShortKey, { bot: "demos" }));
            migrationWrites.push(ctx.data.remove(DEVICE_BOTS, legacyPolShortKey));
          } else {
            shortTextBots.add(bot);
          }
        }
        continue;
      }
      if (row.key.startsWith("personal.")) {
        const parsedBot = parsePersonalBotRecord(row.value);
        if (parsedBot && parsedBot.scopeKey === scopeKey && row.key === personalBotKey(cityDid, me, parsedBot.record.id)) {
          const group = nextPersonalBots.get(scopeKey) ?? new Map<string, DemosPersonalBotRecord>();
          group.set(parsedBot.record.id, parsedBot.record);
          nextPersonalBots.set(scopeKey, group);
        }
        continue;
      }
      if (row.value.removed === true) {
        if (row.key === legacyPolRemovalKey) {
          nextDeviceRemovals.add(demosRemovalKey);
          migrationWrites.push(ctx.data.write(DEVICE_BOTS, demosRemovalKey, { removed: true }));
          migrationWrites.push(ctx.data.remove(DEVICE_BOTS, legacyPolRemovalKey));
        } else {
          nextDeviceRemovals.add(row.key);
        }
      }
    }
    const scopedGroup = nextPersonalBots.get(scopeKey);
    const legacyPolRecord = scopedGroup?.get("pol");
    if (scopedGroup && legacyPolRecord) {
      scopedGroup.delete("pol");
      const existingDemos = scopedGroup.get("demos");
      const migratedRecord: DemosPersonalBotRecord = {
        ...legacyPolRecord,
        id: "demos",
        name: legacyPolRecord.name === "Pol" ? "Demos" : legacyPolRecord.name,
      };
      if (!existingDemos || (existingDemos.removed && !legacyPolRecord.removed)) {
        scopedGroup.set("demos", migratedRecord);
        migrationWrites.push(rosterSync.saveBot({ cityDid, me }, migratedRecord));
      }
      migrationWrites.push(ctx.data.remove(DEVICE_BOTS, legacyPolBotKey));
    }
    if (migrationWrites.length > 0) {
      await Promise.allSettled(migrationWrites);
      if (disposed || revision !== revisionId) return;
    }

    const removedHereLocal = (id: string) => nextDeviceRemovals.size > 0 && nextDeviceRemovals.has(botRemovalKey(cityDid, me, id));
    const projectedBots = projectPersonalBotRoster([...(nextPersonalBots.get(scopeKey)?.values() ?? [])], removedHereLocal).bots;
    const defaultMain = resolveDefaultMainBot(projectedBots, loadedMain, loadedPinnedBots, loadedHiddenBots, loadedBotOrder);
    const normalizedHint = initialBotHint === "pol" ? "demos" : initialBotHint;
    initialBotHint = undefined;
    const storedLastBot = readLastActiveBot(cityDid, me);
    const explicitBotId =
      cur.activeBotId !== undefined
        ? undefined
        : normalizedHint && projectedBots.some((b) => b.id === normalizedHint)
          ? normalizedHint
          : storedLastBot && !loadedHiddenBots.includes(storedLastBot) && projectedBots.some((b) => b.id === storedLastBot)
            ? storedLastBot
            : undefined;
    const targetBotId = cur.activeBotId ?? explicitBotId ?? defaultMain?.id ?? FALLBACK_BOT.id;

    let initialActiveJobId: string | undefined;
    let remainingCacheJobs: readonly CachedJobMeta[] = [];
    let remainingCacheBots: ReadonlySet<string> = new Set();
    const activeCache = turnCache;
    if (activeCache) {
      const hydrated = await hydrateActiveCacheJob({
        cache: activeCache,
        cityDid,
        me,
        revision,
        targetBot: targetBotId,
        deletedJobs: nextDeleted,
        existingByJob: nextTasks,
      });
      if (!hydrated || disposed || revision !== revisionId) return;
      if (hydrated.activeDetail) nextTasks.set(hydrated.activeDetail.job, hydrated.activeDetail);
      initialActiveJobId = hydrated.activeJobId;
      remainingCacheJobs = hydrated.remaining;
      remainingCacheBots = hydrated.remainingBots;
    }

    updateLocal({
      hydrated: true,
      turnCacheHydrating: false,
      hydratingCacheBots: remainingCacheBots,
      byJob: nextTasks,
      stars,
      reminders,
      deletedJobs: nextDeleted,
      deviceRemovals: nextDeviceRemovals,
      shortTextBots,
      personalBots: nextPersonalBots,
      localReceipts: nextLocalReceipts,
      memories: cur.memories,
      webEnabled: savedConnectors?.webEnabled !== false,
      routines: nextRoutines,
      disabledPlugins: loadedDisabledPlugins,
      pinnedBots: loadedPinnedBots,
      hiddenBots: loadedHiddenBots,
      unreadBots: loadedUnreadBots,
      botOrder: loadedBotOrder,
      approvalGrants: loadedApprovalGrants,
      roster: { main: loadedMain, groups },
      ...(explicitBotId !== undefined ? { activeBotId: explicitBotId } : {}),
      ...(cur.activeJobId === undefined && initialActiveJobId !== undefined ? { activeJobId: initialActiveJobId } : {}),
    });
    for (const item of nextTasks.values()) {
      void ensureDeliverablePluginsDescribed(item.deliverables);
    }
    if (activeCache && remainingCacheJobs.length > 0) {
      void hydrateRemainingCacheJobs(activeCache, cityDid, me, revision, remainingCacheJobs);
    }
  };

  let hydratePromise: Promise<void> | undefined;
  const ensureReady = (): Promise<void> => {
    const auth = requireMember();
    const next = auth.ok ? personalBotScopeKey(auth.cityDid, auth.me) : undefined;
    const nextMe = auth.ok ? auth.me : undefined;
    if (next !== identity) {
      const prevIdentity = identity;
      const prevAccountMe = lastAccountMe;
      const accountChanged = prevAccountMe !== undefined && prevAccountMe !== nextMe;
      identity = next;
      lastAccountMe = nextMe;
      if (prevIdentity !== undefined) initialBotHint = undefined;
      rosterSync.reset();
      revisionId++;
      selectionRevision++;
      agentCheck++;
      subscriptions.cancelAll();
      turnStore.clear();
      inFlightAfterEntryId.clear();
      staleApprovalSync.clear();
      if (accountChanged) void turnCache?.clearAccount?.(prevAccountMe).catch(() => undefined);
      pluginsLoadedRevision = -1;
      pluginsInFlight = undefined;
      pendingTurns.clear();
      childReports.clear();
      jobGrants.clear();
      attemptedAutoClears.clear();
      cardQueue.clear();
      lastCompletedSyncAt = 0;
      pendingWorkFailed = false;
      pendingTurnCacheJobs = undefined;
      inFlightRefreshes.clear();
      loadingBotTokens.clear();
      loadingJobTokens.clear();
      clearPrefetchState();
      if (probedRosterReply && probedRosterReply.scope !== next) probedRosterReply = undefined;
      hydratePromise = undefined;
      const preservedAccess = localState.getSnapshot().personalAccess;
      localState.set({
        ...initialLocal(),
        ...(preservedAccess && preservedAccess.scope === next ? { personalAccess: preservedAccess } : {}),
      });
    }
    if (!auth.ok) return Promise.resolve();
    if (!hydratePromise) hydratePromise = loadLocalState(auth.cityDid, auth.me, revisionId);
    return hydratePromise;
  };

  const searchStatus = deriveKept({ revision: 0, syncing: false }, [localState], (_, local) => ({
    revision: local.searchRevision,
    syncing: local.syncingHistory,
  }));

  const state = deriveKept(
    EMPTY_SNAPSHOT,
    [localState, ctx.city.source, agentClient.source, workflowClient.source, outbox.source],
    (_prev, local, view, agentStatus, workflowStatus, allOutboxEntries): DemosSnapshot => {
      const me = view.me ?? "";
      const cityDid = view.did;
      const signedIn = me !== "" && cityDid !== "";
      const canManageCity = signedIn && view.holders.coordinator.includes(me);
      const canUseAssistant = signedIn && hasPersonalAccess(cityDid, me, canManageCity, local);
      if (!canUseAssistant || !local.hydrated || identity !== personalBotScopeKey(cityDid, me)) {
        const probePending =
          signedIn && !canManageCity && Boolean(ctx["svc.demos"]) && local.personalAccess?.scope !== personalBotScopeKey(cityDid, me);
        const ready = !signedIn || (view.loaded && !canUseAssistant && !probePending);
        return {
          ...EMPTY_SNAPSHOT,
          ready,
          me,
          city: cityDid || null,
          canManageCity,
          canUseAssistant,
          cityClosed: view.closed !== undefined,
          readiness: agentStatus.readiness,
          workflowReadiness: workflowStatus.readiness,
        };
      }
      const activeOwner = me;

      const eventReminders = local.reminders.get(reminderKey(cityDid, me));
      const visibleDetails = visibleTasks(local, me);
      const removedHere = (id: string) => local.deviceRemovals.size > 0 && local.deviceRemovals.has(botRemovalKey(cityDid, me, id));
      const { bots, deletedBots, managedBotIds } = projectPersonalBotRoster(
        [...(local.personalBots.get(personalBotScopeKey(cityDid, me))?.values() ?? [])],
        removedHere,
        local.supportsShortTexts ? local.shortTextBots : undefined,
      );
      const main = resolveDefaultMainBot(bots, local.roster.main, local.pinnedBots, local.hiddenBots, local.botOrder);
      const activeBot = bots.find((bot) => bot.id === local.activeBotId) ?? main ?? FALLBACK_BOT;

      const chatDetails = visibleDetails.filter((task) => inChat(task) !== false);
      const tasks = chatDetails.map(toSummary);
      const selected = local.activeJobId !== undefined ? visibleDetails.find((t) => t.job === local.activeJobId) : undefined;
      const hasRoutineEntry = (t: DemosTaskDetail) =>
        Boolean(t.recapProvenance) || (t.entries?.some((e) => e.kind === "routine") ?? false) || t.events.some((e) => e.kind === "routine");
      const currentChat = chatDetails.find((task) => task.bot === activeBot.id && !hasRoutineEntry(task));
      const active =
        selected && inChat(selected) === false
          ? (currentChat ?? chatDetails.find((task) => task.bot === activeBot.id && inChat(task) === true))
          : selected && hasRoutineEntry(selected)
            ? (currentChat ?? selected)
            : selected;

      const statusRecord: Record<string, DemosBotStatus> = Object.create(null);
      const memories: DemosMemoryItem[] = [];
      const liveByJob = turnStore.liveSource.getSnapshot();
      const taskOutputOf = (job: DemosTaskDetail | undefined): string | undefined => {
        if (!job) return undefined;
        const trackedCommitted = turnStore.getCommitted(job.job);
        const liveText =
          job.state === "running"
            ? (trackedCommitted ? liveByJob.get(job.job)?.settledText : liveTurnForTask(job)?.text)?.trim()
            : undefined;
        if (liveText) return liveText;
        const turns = trackedCommitted ? trackedCommitted.getCommittedTurns() : committedTurnsForTask(job);
        const lastAssistant = turns.findLast((turn): turn is DemosAssistantTurn => turn.kind === "assistant" && Boolean(turn.text.trim()));
        if (lastAssistant) return lastAssistant.text;
        for (let i = job.events.length - 1; i >= 0; i--) {
          const ev = job.events[i];
          if (ev?.kind !== "assistant") continue;
          const parsed = parseEventJson(ev.data);
          const evText = typeof parsed?.text === "string" ? parsed.text.trim() : "";
          if (evText) return evText;
        }
        return job.text?.trim() || undefined;
      };
      for (const bot of bots) {
        const remoteStatus = local.botStatuses.get(memoryScope(activeOwner, bot.id));
        const botJobs = chatDetails.filter((t) => t.bot === bot.id);
        const latestJob = botJobs[0];
        const useRemote =
          remoteStatus?.job &&
          !local.deletedJobs.has(remoteStatus.job) &&
          (hasOpenTask(remoteStatus.state) ||
            !latestJob ||
            (!hasOpenTask(latestJob.state) && remoteStatus.updatedAt > latestJob.updatedAt));
        const head = useRemote ? remoteStatus : latestJob;
        const remoteJob = remoteStatus?.job ? botJobs.find((job) => job.job === remoteStatus.job) : undefined;
        const matchingRemoteSummary =
          remoteStatus?.lastSummary && (!latestJob || !remoteStatus.job || remoteStatus.job === latestJob.job)
            ? remoteStatus.lastSummary
            : undefined;
        const rawSummary = useRemote
          ? remoteJob && (hasOpenTask(remoteJob.state) || remoteJob.updatedAt >= (remoteStatus?.updatedAt ?? 0))
            ? (taskOutputOf(remoteJob) ?? remoteStatus?.lastSummary)
            : (remoteStatus?.lastSummary ?? taskOutputOf(remoteJob))
          : (taskOutputOf(latestJob) ?? matchingRemoteSummary);
        const summary = botPreviewText(rawSummary, head?.job);

        const cached = local.memories.get(memoryScope(activeOwner, bot.id));
        const botMemories = cached ? Array.from(cached.values(), (entry) => entry.item) : [];
        memories.push(...botMemories);
        const routCount = [...local.routines.values()].filter((r) => r.bot === bot.id && r.owner === activeOwner).length;
        statusRecord[bot.id] = {
          bot: bot.id,
          hasOpenWork: visibleDetails.some((task) => task.bot === bot.id && hasOpenTask(task.state)),
          owner: remoteStatus?.owner || activeOwner,
          ...(head?.job ? { job: head.job } : {}),
          ...(head?.state ? { state: head.state } : {}),
          unread: remoteStatus?.unread ?? 0,
          memoryCount: cached?.size ?? remoteStatus?.memoryCount ?? 0,
          routineCount: Math.max(remoteStatus?.routineCount ?? 0, routCount),
          ...(summary ? { lastSummary: summary.slice(0, 180) } : {}),
          ...(remoteStatus?.workspaceSeq !== undefined ? { workspaceSeq: remoteStatus.workspaceSeq } : {}),
          ...(remoteStatus?.workspaceBytes !== undefined ? { workspaceBytes: remoteStatus.workspaceBytes } : {}),
          updatedAt: Math.max(remoteStatus?.updatedAt ?? 0, latestJob?.updatedAt ?? 0),
        };
      }

      const visibleBotIds = new Set(bots.map((b) => b.id));
      memories.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
      const cachedShared = local.memories.get(memoryScope(activeOwner, SHARED_MEMORY_BOT));
      const sharedMemories = cachedShared
        ? Array.from(cachedShared.values(), (entry) => entry.item).sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
        : [];
      const routines = [...local.routines.values()]
        .filter((r) => visibleBotIds.has(r.bot) && r.owner === activeOwner)
        .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
      const imChannels = [...local.imChannels.values()]
        .filter((ch) => ch.owner === activeOwner || (canManageCity && cityDid !== "" && ch.owner === cityDid))
        .sort(
          (a, b) =>
            Number(a.owner !== activeOwner) - Number(b.owner !== activeOwner) ||
            a.bot.localeCompare(b.bot) ||
            a.platform.localeCompare(b.platform),
        );

      const mergedReceipts = [...local.localReceipts.values()]
        .filter((receipt) => receipt.by === me && receipt.scope === "self")
        .sort((a, b) => b.at - a.at || (a.cid < b.cid ? -1 : a.cid > b.cid ? 1 : 0) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

      let readiness: ServiceReadinessState = agentStatus.readiness;
      let connection: DemosSnapshot["connection"];
      if (
        !ctx["svc.demos"] ||
        agentStatus.readiness === "not_found" ||
        agentStatus.readiness === "auth_expired" ||
        agentStatus.readiness === "forbidden"
      ) {
        connection = "absent";
        if (!ctx["svc.demos"]) readiness = "not_found";
      } else if (agentStatus.readiness === "discovering" || agentStatus.readiness === "authenticating") {
        connection = "checking";
      } else if (agentStatus.readiness === "offline" || agentStatus.readiness === "unavailable") {
        connection = "offline";
      } else if (local.agentKeyState === "setup") {
        connection = "setup";
      } else if (local.agentKeyState === "ready") {
        connection = "ready";
      } else if (local.agentKeyState === "offline") {
        connection = "offline";
        if (ctx["domain.services"] === undefined) readiness = "offline";
      } else {
        connection = "checking";
      }

      const activeViewTask = active && !editorialEvent(active) ? active : undefined;
      const hasVisibleActiveChat = Boolean(
        activeViewTask &&
          activeViewTask.bot === activeBot.id &&
          !activeViewTask.summaryOnly &&
          ((activeViewTask.entries?.length ?? 0) > 0 ||
            activeViewTask.deliverables.length > 0 ||
            Boolean(activeViewTask.text) ||
            Boolean(activeViewTask.ask) ||
            hasOpenTask(activeViewTask.state)),
      );
      const activeSummaryJob = visibleDetails.find((task) => task.bot === activeBot.id && task.summaryOnly)?.job;
      const activeStatusJob = statusRecord[activeBot.id]?.job;
      const activeSelectedTask = local.activeJobId !== undefined ? local.byJob.get(local.activeJobId) : undefined;
      const knownUnhydratedActiveJob =
        (local.activeJobId !== undefined &&
        (!activeSelectedTask || activeSelectedTask.bot === activeBot.id) &&
        !isTaskHydrated(activeSelectedTask)
          ? local.activeJobId
          : undefined) ??
        activeSummaryJob ??
        (activeStatusJob && !isTaskHydrated(local.byJob.get(activeStatusJob)) ? activeStatusJob : undefined);
      const activeChatLoading =
        !hasVisibleActiveChat &&
        (local.turnCacheHydrating ||
          local.hydratingCacheBots.has(activeBot.id) ||
          (Boolean(ctx["svc.demos"]) &&
            (connection === "checking" ||
              (connection === "offline" && local.stateCheckInFlight) ||
              (connection === "ready" &&
                ((!local.initialHistorySettled && (local.syncingHistory || local.stateCheckInFlight)) ||
                  local.loadingBots.has(activeBot.id) ||
                  Boolean(knownUnhydratedActiveJob && (local.loadingJobs.has(knownUnhydratedActiveJob) || local.syncingHistory)))))));
      const activeBotScope = cityDid !== "" ? formatOutboxScope(cityDid, me, `bot:${activeBot.id}`) : "";
      const legacyPolBotScope = cityDid !== "" && activeBot.id === "demos" ? formatOutboxScope(cityDid, me, "bot:pol") : "";
      const activeJobScope = cityDid !== "" && activeViewTask ? formatOutboxScope(cityDid, me, `job:${activeViewTask.job}`) : "";
      const pendingSubmissions: DemosPendingSubmission[] = allOutboxEntries
        .filter((entry) => {
          if (
            entry.scope !== activeBotScope &&
            (legacyPolBotScope === "" || entry.scope !== legacyPolBotScope) &&
            (activeJobScope === "" || entry.scope !== activeJobScope)
          )
            return false;
          if (entry.delivery === "rejected") return false;
          if (entry.delivery === "accepted") {
            if (entry.execution === "failed") return true;
            if (entry.execution !== "running") return false;
            if (entry.operation === "demos.send" || entry.operation === "agent.start" || entry.operation === "agent.say") {
              const targetJob =
                typeof entry.receipt?.threadId === "string"
                  ? entry.receipt.threadId
                  : typeof entry.receipt?.job === "string"
                    ? entry.receipt.job
                    : typeof entry.meta.job === "string"
                      ? entry.meta.job
                      : undefined;
              if (targetJob) {
                if (turnStore.hasCommittedRequestId(targetJob, entry.requestId)) return false;
                if (turnStore.hasQueuedRequestId(targetJob, entry.requestId)) return false;
                const committed = turnStore.getCommitted(targetJob);
                const afterSeq =
                  inFlightAfterEntryId.get(entry.requestId) ?? (typeof entry.meta.afterSeq === "number" ? entry.meta.afterSeq : 0);
                if (committed && committed.hasCommittedUserAfter(afterSeq)) return false;
                const targetTask = local.byJob.get(targetJob);
                if (targetTask && !isRunning(targetTask)) return false;
              }
            }
            return true;
          }
          return true;
        })
        .map((entry) => {
          const metaJob =
            typeof entry.meta.job === "string"
              ? entry.meta.job
              : typeof entry.receipt?.threadId === "string"
                ? entry.receipt.threadId
                : typeof entry.receipt?.job === "string"
                  ? entry.receipt.job
                  : undefined;
          const metaText = typeof entry.meta.text === "string" ? entry.meta.text : undefined;
          const metaAfterSeq =
            inFlightAfterEntryId.get(entry.requestId) ?? (typeof entry.meta.afterSeq === "number" ? entry.meta.afterSeq : undefined);
          const metaAttachments = Array.isArray(entry.meta.attachmentNames)
            ? entry.meta.attachmentNames.filter((n): n is string => typeof n === "string" && n.length > 0)
            : undefined;
          const rawMetaBot = typeof entry.meta.bot === "string" ? entry.meta.bot : activeBot.id;
          return {
            requestId: entry.requestId,
            operation: entry.operation,
            bot: rawMetaBot === "pol" ? "demos" : rawMetaBot,
            ...(metaJob ? { job: metaJob } : {}),
            ...(metaText !== undefined ? { text: metaText } : {}),
            ...(metaAfterSeq !== undefined ? { afterSeq: metaAfterSeq } : {}),
            ...(metaAttachments && metaAttachments.length > 0 ? { attachments: metaAttachments } : {}),
            ...(entry.meta.localContext === true ? { localContext: true } : {}),
            delivery: entry.delivery,
            execution: entry.execution,
            ...(entry.errorCode ? { errorCode: entry.errorCode } : {}),
            ...(entry.errorMessage ? { errorMessage: entry.errorMessage } : {}),
            ...(entry.unsaved === true ? { unsaved: true } : {}),
            createdAt: entry.createdAt,
            updatedAt: entry.updatedAt,
          };
        });

      return {
        ready: true,
        syncingHistory: local.syncingHistory,
        ...(activeChatLoading ? { activeChatLoading: true } : {}),
        mode: connection === "ready" ? "agent" : "none",
        connection,
        readiness,
        workflowReadiness: workflowStatus.readiness,
        busy: local.busy,
        webEnabled: local.webEnabled,
        me,
        city: cityDid !== "" ? cityDid : null,
        cityClosed: view.closed !== undefined,
        canManageCity,
        canUseAssistant,
        waitingForWorkflow: !workflowStatus.ready,
        scope: "self",
        activeBot,
        bots,
        deletedBots,
        managedBotIds,
        botStatuses: statusRecord,
        memories,
        sharedMemories,
        routines,
        imChannels,
        ...(local.managedTelegramBotUsername ? { managedTelegramBotUsername: local.managedTelegramBotUsername } : {}),
        maxAttachmentBytes: local.maxAttachmentBytes,
        ...(local.maxAttachmentChunkBytes !== undefined ? { maxAttachmentChunkBytes: local.maxAttachmentChunkBytes } : {}),
        ...(local.maxAttachmentHttpStreamBytes !== undefined ? { maxAttachmentHttpStreamBytes: local.maxAttachmentHttpStreamBytes } : {}),
        ...(local.maxAttachmentInlineBytes !== undefined ? { maxAttachmentInlineBytes: local.maxAttachmentInlineBytes } : {}),
        maxAttachments: local.maxAttachments,
        plugins: local.plugins,
        disabledPlugins: local.disabledPlugins,
        pinnedBots: local.pinnedBots,
        hiddenBots: local.hiddenBots,
        unreadBots: local.unreadBots,
        botOrder: local.botOrder,
        ...(main ? { mainBot: main.id } : {}),
        botGroups: Object.fromEntries(Object.entries(local.roster.groups).filter(([id]) => visibleBotIds.has(id))),
        tasks,
        libraryTasks: visibleBotIds.has(activeBot.id)
          ? visibleDetails.filter((task) => task.bot === activeBot.id).slice(0, MAX_CACHED_TASKS_ITEMS)
          : [],
        starredItems: visibleBotIds.has(activeBot.id) ? (local.stars.get(libraryKey(cityDid, me, activeBot.id)) ?? []) : [],
        ...(eventReminders ? { eventReminders } : {}),
        residents: view.loaded && view.residents.includes(me) ? view.residents : [],
        receipts: mergedReceipts,
        ...(pendingSubmissions.length > 0 ? { pendingSubmissions } : {}),
        ...(activeViewTask ? { active: activeViewTask } : {}),
        ...(signedIn && local.error !== undefined ? { error: local.error } : {}),
      };
    },
  );

  const resolveBotAndOwner = (
    requestedBotId?: string,
  ):
    | { readonly ok: true; readonly bot: DemosBot; readonly owner: string; readonly scope: "self" }
    | { readonly ok: false; readonly outcome: ActionOutcome<never> } => {
    const auth = requireMember();
    if (!auth.ok) return auth;
    const snap = state.getSnapshot();
    const id = requestedBotId?.trim() || snap.activeBot.id;
    const found = snap.bots.find((b) => b.id === id);
    if (!found) {
      return {
        ok: false,
        outcome: {
          ok: false,
          error: {
            code: "not_found",
            field: "bot",
            retryable: false,
            messageKey: "No Agent matches that identifier.",
          },
        },
      };
    }
    return {
      ok: true,
      bot: found,
      owner: auth.me,
      scope: "self",
    };
  };

  const pluginFreeRoutine = (task: DemosTaskDetail): boolean =>
    !directChat(task) &&
    (task.profile === "writing" ||
      Boolean(task.recapProvenance) ||
      (task.entries ?? []).some((entry) => {
        if (entry.kind !== "routine" || !entry.data) return false;
        const data = parseEventJson(entry.data);
        return Boolean(
          recapSource(entry.data) ||
            automaticArticle(entry.data) ||
            cityArticle(entry.data) ||
            (isPlainRecord(data?.article) && isPlainRecord(data.waitingFor)),
        );
      }));

  const grantsNarrowed = (task: DemosTaskDetail): boolean => {
    const view = state.getSnapshot();
    const bot = view.bots.find((b) => b.id === task.bot);
    if (!bot || task.owner !== view.me || task.scope !== "self") return true;
    const saved = jobGrants.get(task.job);
    if (!saved?.plugins) {
      if (pluginFreeRoutine(task)) return false;
      return bot.restored === true || bot.plugins.length > 0 || view.disabledPlugins.length > 0;
    }
    const allowed = resolveBotConnectedPlugins(bot, view.plugins, view.disabledPlugins);
    return saved.plugins.some((name) => !allowed.includes(name));
  };
  const pendingDrafts = new Set<string>();
  const receiveInPost = async (task: DemosTaskDetail): Promise<void> => {
    const bus = ctx.commandBus;
    const revision = revisionId;
    const key = JSON.stringify([revision, task.job]);
    if (
      !bus ||
      disposed ||
      task.postDraftId ||
      pendingDrafts.has(key) ||
      !verifiedArticle(task) ||
      !canReceiveInPost(state.getSnapshot(), task)
    )
      return;
    pendingDrafts.add(key);
    try {
      const result = await bus.invoke("post", "syncRecaps", { job: task.job, wait: true }).catch(() => undefined);
      if (
        !result?.ok ||
        !isPlainRecord(result.data) ||
        typeof result.data.draftId !== "string" ||
        !result.data.draftId.trim() ||
        disposed ||
        revision !== revisionId
      )
        return;
      const current = localState.getSnapshot().byJob;
      const latest = current.get(task.job);
      if (!latest || !verifiedArticle(latest) || !canReceiveInPost(state.getSnapshot(), latest) || !sameArticle(task, latest)) return;
      const delivered = { ...latest, postDraftId: result.data.draftId };
      await upsertTask(delivered);
    } finally {
      pendingDrafts.delete(key);
    }
  };

  const retryPendingWork = () => {
    for (const task of localState.getSnapshot().byJob.values()) {
      if (task.state === "waiting_approval") {
        void resumeConnectedTask(task);
        void autoClearGrantedPrompt(task);
      }
      if (
        !task.postDraftId &&
        task.state === "done" &&
        (Boolean(task.recapProvenance) ||
          (task.entries?.some((e) => e.kind === "routine") ?? false) ||
          task.events.some((e) => e.kind === "routine"))
      )
        void receiveInPost(task);
    }
  };

  const toCachedJobMeta = (cityDid: string, task: DemosTaskDetail): CachedJobMeta => ({
    cityDid,
    job: task.job,
    ...(task.conversationId !== undefined ? { conversationId: task.conversationId } : {}),
    bot: task.bot,
    owner: task.owner,
    scope: task.scope,
    role: task.role,
    state: task.state,
    ask: task.ask,
    steps: task.steps,
    tokens: task.tokens,
    ...(task.text !== undefined ? { text: task.text } : {}),
    ...(task.stopReason !== undefined ? { stopReason: task.stopReason } : {}),
    ...(task.error !== undefined ? { error: task.error } : {}),
    ...(task.errorKind !== undefined ? { errorKind: task.errorKind } : {}),
    ...(task.unread !== undefined ? { unread: task.unread } : {}),
    ...(task.profile !== undefined ? { profile: task.profile } : {}),
    ...(task.roomId !== undefined ? { roomId: task.roomId } : {}),
    ...(task.postDraftId !== undefined ? { postDraftId: task.postDraftId } : {}),
    ...(task.replyMode !== undefined ? { replyMode: task.replyMode } : {}),
    plan: task.plan,
    checkpoints: task.checkpoints,
    deliverables: task.deliverables,
    ...(task.recapProvenance ? { recapProvenance: task.recapProvenance } : {}),
    ...(task.delegatedChildren ? { delegatedChildren: task.delegatedChildren } : {}),
    ...(task.inChat !== undefined ? { inChat: task.inChat } : {}),
    ...(task.hasBackgroundOrigin !== undefined ? { hasBackgroundOrigin: task.hasBackgroundOrigin } : {}),
    ...(task.hasMoreBefore ? { hasMoreBefore: true } : {}),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  });

  interface IdleReport {
    readonly child: DemosTaskDetail;
    readonly seq: number;
    readonly city: string;
    readonly room: string | undefined;
    readonly revision: number;
    readonly check: number;
    readonly agent: NonNullable<DemosCtx["svc.demos"]>;
    checking?: DemosTaskDetail;
  }

  const unchangedIdlePage = (page: RemoteThreadSnapshot, child: DemosTaskDetail) => {
    const { thread, cursor } = page;
    const validInteger = (n: unknown) => (typeof n === "number" || typeof n === "bigint") && Number.isSafeInteger(Number(n));
    return (
      validInteger(cursor) &&
      Number(cursor) === child.eventCursor &&
      thread.state === "idle" &&
      !thread.error &&
      !thread.errorKind &&
      typeof thread.title === "string" &&
      validInteger(thread.tokens) &&
      validInteger(thread.createdAt) &&
      validInteger(thread.updatedAt) &&
      validInteger(thread.artifactCount) &&
      Number(thread.artifactCount) === child.deliverables.length &&
      !page.live &&
      page.hasMoreAfter !== true &&
      typeof page.hasMoreBefore === "boolean" &&
      page.messages.length === 0 &&
      Array.isArray(page.queued) &&
      page.queued.length === 0
    );
  };

  const checkReportedChild = async (report: IdleReport, parent: DemosTaskDetail) => {
    const { child, agent } = report;
    const sameScope = (task?: DemosTaskDetail): task is DemosTaskDetail =>
      !!task &&
      !task.accessError &&
      task.scope === "self" &&
      task.owner === child.owner &&
      task.bot === child.bot &&
      resolveTaskRoomId(task) === report.room;
    const current = () => {
      const auth = requireMember();
      if (
        disposed ||
        !auth.ok ||
        auth.closed ||
        auth.me !== child.owner ||
        auth.cityDid !== report.city ||
        revisionId !== report.revision ||
        agentCheck !== report.check ||
        ctx["svc.demos"] !== agent ||
        subscriptions.has(child.job)
      )
        return;
      const local = localState.getSnapshot();
      const latest = local.byJob.get(child.job);
      const chat = local.byJob.get(parent.job);
      if (
        local.deletedJobs.has(parent.job) ||
        local.deletedJobs.has(child.job) ||
        !sameScope(latest) ||
        !sameScope(chat) ||
        !needsWatch(latest)
      )
        return;
      return { unchanged: latest === child && chat === parent };
    };
    const before = current();
    if (!before || report.checking === parent) return;
    if (!before.unchanged) return void followJob(child.job);
    report.checking = parent;
    try {
      const { snapshot } = await callThreadGet(agent, { threadId: child.job, limit: 0 });
      const { thread } = snapshot;
      if (thread.threadId !== child.job || thread.ownerDid !== child.owner || thread.botId !== child.bot) return;
      const after = current();
      if (!after || report.checking !== parent || (after.unchanged && unchangedIdlePage(snapshot, child))) return;
      void followJob(child.job);
    } catch (error) {
      if (classifyServiceFailure(error, { dispatched: true }).retryable && report.checking === parent && current())
        void followJob(child.job);
    } finally {
      if (report.checking === parent) delete report.checking;
    }
  };

  const followParent = (child: DemosTaskDetail, subscription?: RemoteThreadSnapshot) => {
    if (child.scope !== "self") return;
    const childEntries = child.entries ?? [];
    const trigger = childEntries.findLast((entry) => entry.kind === "routine");
    const rawTrigger = trigger?.data ?? child.recapProvenance?.triggerJson;
    const link = rawTrigger ? parseEventJson(rawTrigger) : undefined;
    if (!rawTrigger || link?.manual !== true || link.followUp !== true || typeof link.parentJob !== "string") return;
    const wait =
      (child.state === "queued" || child.state === "running") && isPlainRecord(link.waitingFor) ? link.waitingFor.status : undefined;
    if (child.state === "running" && !wait) return;
    const current = localState.getSnapshot();
    const parent = current.byJob.get(link.parentJob);
    if (
      !parent ||
      parent.job === child.job ||
      parent.scope !== "self" ||
      parent.owner !== child.owner ||
      parent.bot !== child.bot ||
      parent.accessError ||
      !directChat(parent) ||
      current.byJob.get(child.job) !== child
    )
      return;
    if (!wait && !["done", "stopped", "failed", "waiting_approval"].includes(child.state)) return;
    const seq = wait ? (trigger?.entryId ?? entryCursor(child)) : entryCursor(child);
    const key = wait ? `wait:${wait}` : `${child.state}:${seq}`;
    if (childReports.get(child.job) === key) return;
    childReports.set(child.job, key);
    if (childReports.size > MAX_CACHED_TASKS_ITEMS) childReports.delete(childReports.keys().next().value ?? "");
    const parentEntries = parent.entries ?? [];
    if (
      parentEntries.some((entry) => {
        if (entry.kind !== "delegation" || !entry.data) return false;
        const ref = parseEventJson(entry.data)?.delegation;
        return isPlainRecord(ref) && ref.job === child.job && typeof ref.seq === "number" && ref.seq >= seq;
      })
    )
      return;
    const agent = ctx["svc.demos"];
    const room = resolveTaskRoomId(child);
    const report =
      agent?.watch &&
      subscription?.thread.state === "idle" &&
      !subscription.live &&
      child.state === "waiting_approval" &&
      !child.summaryOnly &&
      !child.accessError &&
      !child.hasMoreBefore &&
      !child.hasMoreAfter &&
      !child.queued?.length &&
      child.pending &&
      child.pending.tool !== "ask_owner" &&
      !child.question &&
      !childEntries.some((e) => e.kind === "question") &&
      Number.isSafeInteger(child.eventCursor) &&
      (child.eventCursor ?? 0) > 0 &&
      Number(subscription.cursor) === child.eventCursor &&
      resolveTaskRoomId(parent) === room
        ? { child, seq, agent, room, city: ctx.city.source.getSnapshot().did, revision: revisionId, check: agentCheck }
        : undefined;
    void followJob(parent.job, { parent, report });
  };

  const applyRemoteSnapshot = async (
    jobId: string,
    remoteSnap: RemoteThreadSnapshot,
    replaceEntries: boolean,
    subscription?: { report: IdleReport | undefined },
  ): Promise<DemosTaskDetail> => {
    const view = ctx.city.source.getSnapshot();
    const thread = remoteSnap.thread;
    if (!requireMember().ok || !thread.ownerDid || thread.ownerDid !== view.me || thread.threadId !== jobId)
      throw Object.assign(new Error("This conversation is unavailable."), { word: "deny" });
    const existing = localState.getSnapshot().byJob.get(jobId);
    const previousSeq = entryCursor(existing);
    const mappedState = mapThreadState(thread.state);
    const incomingEntries = messagesToTurnEntries(remoteSnap.messages);
    const timing = pendingTurns.get(jobId);
    if (timing) {
      if (timing.seq === undefined) {
        let awaitingPrompt = true;
        for (const entry of incomingEntries) {
          const seq = Number(entry.entryId);
          if (seq <= timing.after) continue;
          if (entry.kind === "status" && (entry.mode === "done" || entry.mode === "failed" || entry.mode === "stopped"))
            awaitingPrompt = true;
          if (awaitingPrompt && entry.kind === "user") {
            timing.seq = seq;
            awaitingPrompt = false;
          }
        }
      }
      if (!isRunning({ state: mappedState })) pendingTurns.delete(jobId);
    }
    const now = ctx.clock.now();
    const candidate = mergeRemoteThreadSnapshot({
      ...(timing?.seq
        ? {
            timing: {
              turn: toHex(sha256(utf8(`${jobId}:${timing.seq}`))).slice(0, 16),
              seq: timing.seq,
              acceptedMs: timing.acceptedMs,
              snapshotMs: Math.round(performance.now() - timing.sent),
            },
          }
        : {}),
      jobId,
      snapshot: remoteSnap,
      existing,
      cityDid: view.did,
      now,
      replaceEntries,
    });

    const applied = turnStore.applyView({
      job: jobId,
      view: {
        revision: candidate.revision ?? 0,
        entries: incomingEntries,
        hasMoreBefore: candidate.hasMoreBefore,
        beforeEntryId: candidate.beforeEntryId,
        live: remoteSnap.live,
        queued: remoteSnap.queued,
        pending: candidate.pending,
        question: candidate.question,
      },
      candidate,
      ...(existing ? { existing } : {}),
      replaceEntries,
      immediateLive: true,
    });

    const committed = turnStore.getCommitted(jobId);
    if (!applied.committedChanged && !applied.coarseChanged && existing) {
      return existing;
    }

    const beforeEntryId = committed?.beforeEntryId;
    const { hasMoreBefore: _candMore, beforeEntryId: _candBefore, ...candidateBase } = candidate;
    const withEntries: DemosTaskDetail = committed
      ? {
          ...candidateBase,
          entries: committed.entries,
          ...(committed.hasMoreBefore ? { hasMoreBefore: true } : {}),
          ...(committed.hasMoreBefore && beforeEntryId !== undefined ? { beforeEntryId } : {}),
        }
      : candidate;

    const detail =
      existing?.postDraftId && candidate.profile === "writing" && verifiedArticle(withEntries) && sameArticle(existing, withEntries)
        ? { ...withEntries, postDraftId: existing.postDraftId }
        : withEntries;

    const revision = revisionId;
    const chat = directChat(detail);
    const children = chat ? delegatedJobs(detail) : childDrafts(detail);
    await upsertTask(detail, true);
    if (turnCache && applied.addedEntries.length > 0) {
      void turnCache.appendEntries(view.did, jobId, detail.conversationId, applied.addedEntries).catch(() => undefined);
    }
    if (turnCache && applied.coarseChanged) {
      void turnCache.putJob(toCachedJobMeta(view.did, detail)).catch(() => undefined);
    }
    if (revision !== revisionId || disposed) return detail;
    followParent(detail, subscription ? remoteSnap : undefined);
    if (detail.profile === "writing") void receiveInPost(detail);
    if (detail.state === "waiting_approval") {
      void resumeConnectedTask(detail);
      void autoClearGrantedPrompt(detail);
    }
    for (const job of children) {
      const known = localState.getSnapshot().byJob.get(job);
      if (subscriptions.has(job)) continue;
      if (known && !known.summaryOnly) {
        if (!needsWatch(known)) continue;
        const report = subscription?.report;
        if (
          report?.child.job === job &&
          chat &&
          applied.addedEntries.some((entry) => {
            if (entry.entryId <= previousSeq || entry.kind !== "delegation" || !entry.data) return false;
            const ref = parseEventJson(entry.data)?.delegation;
            return isPlainRecord(ref) && ref.job === job && ref.seq === report.seq;
          })
        )
          void checkReportedChild(report, detail);
        else void followJob(job);
        continue;
      }
      void openTask(job, false, () => !disposed && revision === revisionId);
    }
    const nextExec = executionForJobState(detail.state);
    const execErr = detail.state === "failed" ? detail.error : undefined;
    if (view.did && view.me) {
      const botScope = formatOutboxScope(view.did, view.me, `bot:${detail.bot}`);
      const jobScope = formatOutboxScope(view.did, view.me, `job:${jobId}`);
      for (const entry of [...outbox.entries(botScope), ...outbox.entries(jobScope)]) {
        const entryJob =
          typeof entry.receipt?.threadId === "string"
            ? entry.receipt.threadId
            : typeof entry.receipt?.job === "string"
              ? entry.receipt.job
              : entry.meta.job;
        if (entry.delivery === "accepted" && entryJob === jobId && entry.execution !== nextExec) {
          void outbox.updateExecution(entry.scope, entry.requestId, nextExec, execErr);
        }
      }
    }
    updateLocal({
      clearError: true,
      ...(localState.getSnapshot().agentKeyState === "offline" ? { agentKeyState: "ready" } : {}),
    });
    return detail;
  };

  let syncBotsStatusRef: () => Promise<void> = async () => {};
  let syncBotHomeRef: (botId: string, markRead?: boolean, current?: () => boolean) => Promise<string | undefined> = async () => undefined;
  let syncBotExtrasRef: (botId: string, current?: () => boolean) => Promise<void> = async () => {};
  let syncBotBrainRef: (botId: string, markRead?: boolean) => Promise<string | undefined> = async () => undefined;
  let syncImChannelsRef: () => Promise<void> = async () => {};

  const { needsWatch } = subscriptions;
  const followJob = async (
    jobId: string,
    { parent, queued = false, report }: { parent?: DemosTaskDetail; queued?: boolean; report?: IdleReport | undefined } = {},
  ): Promise<void> => {
    if (disposed || !requireMember().ok || localState.getSnapshot().deletedJobs.has(jobId)) return;
    if (subscriptions.has(jobId) && (!parent || needsWatch(parent))) return subscriptions.wakeJob(jobId, queued);
    const existingForWatch = localState.getSnapshot().byJob.get(jobId);
    const releaseFollow = !isTaskHydrated(existingForWatch) ? beginLoadingJob(jobId) : undefined;
    try {
      await subscriptions.follow(
        jobId,
        () => {
          const curTask = localState.getSnapshot().byJob.get(jobId);
          const needsFullTail = !ctx["svc.demos"]?.watch && staleApprovalSync.has(jobId);
          return { seq: needsFullTail ? 0 : entryCursor(curTask), eventSeq: curTask?.eventCursor ?? 0 };
        },
        async (frame, afterSeq, replaceEntries) => {
          try {
            const cached = localState.getSnapshot().byJob.get(jobId);
            const snap = frame.kind === "get" ? frame.snapshot : subscribeSnapshotToThreadSnapshot(frame.snapshot, cached, ctx.clock.now());
            const mappedState = mapThreadState(snap.thread.state);
            if (parent && (!cached || cached.bot !== parent.bot || snap.thread.botId !== parent.bot))
              throw new Error("This conversation is unavailable.");
            const incomingMsgs = frame.kind === "get" ? frame.snapshot.messages : extractSubscribeMessages(frame.snapshot);
            const staleSync = staleApprovalSync.get(jobId);
            if (staleSync && frame.kind === "get") {
              const minMsgSeq = incomingMsgs.reduce((min, m) => Math.min(min, Number(m.seq)), Number.POSITIVE_INFINITY);
              const covered =
                staleSync.entrySeq <= 0 ||
                incomingMsgs.length === 0 ||
                minMsgSeq <= staleSync.entrySeq ||
                (frame.snapshot.hasMoreBefore && incomingMsgs.length >= 50) ||
                incomingMsgs.some((m) =>
                  normalizeDemosMessageBlocks(m.blocksJson).some(
                    (b) => b.kind === "device_work" && b.workId === staleSync.callId && b.status !== "pending",
                  ),
                );
              if (covered) staleApprovalSync.delete(jobId);
            }
            const hasNewSeq = incomingMsgs.some((m) => Number(m.seq) > afterSeq);
            const hasEventUpdate =
              frame.kind === "subscribe" &&
              (frame.snapshot.events.length > 0 || Number(frame.snapshot.cursor) > (cached?.eventCursor ?? 0));
            if (cached?.state === "stopped" && cached.stopReason === "stopped by user" && isRunning({ state: mappedState }) && !hasNewSeq)
              return;
            const cachedCursor = cached?.eventCursor ?? 0;
            const frameCursor = frame.kind === "subscribe" ? Number(frame.snapshot.cursor) : 0;
            if (
              frame.kind === "subscribe" &&
              cached &&
              isRunning(cached) &&
              cachedCursor > 0 &&
              frameCursor > 0 &&
              frameCursor < cachedCursor &&
              !hasNewSeq
            )
              return;
            if (
              cached &&
              afterSeq > 0 &&
              !replaceEntries &&
              !isRunning(cached) &&
              mappedState === cached.state &&
              !hasNewSeq &&
              !hasEventUpdate
            )
              return;
            const memoryAfterSeq = afterSeq > 0 ? afterSeq : entryCursor(cached);
            const detail = await applyRemoteSnapshot(jobId, snap, replaceEntries, frame.kind === "subscribe" ? { report } : undefined);
            if (disposed || localState.getSnapshot().byJob.get(jobId) !== detail) return;
            const sawArtifact = incomingMsgs.some((m) => normalizeDemosMessageBlocks(m.blocksJson).some((b) => b.kind === "artifact"));
            const agent = ctx["svc.demos"];
            const hasNewArtifacts = sawArtifact || Number(snap.thread.artifactCount ?? 0) > detail.deliverables.length;
            if (frame.kind === "subscribe" && agent && hasNewArtifacts) {
              void refreshTask(agent, jobId);
            }
            if (!isRunning(detail)) {
              void syncBotsStatusRef();
              void syncBotBrainRef(detail.bot, false);
            } else if (
              incomingMsgs.some((m) => {
                if (Number(m.seq) <= memoryAfterSeq) return false;
                return normalizeDemosMessageBlocks(m.blocksJson).some(
                  (b) =>
                    b.kind === "tool" &&
                    (b.tool === "remember" ||
                      b.tool === "personal_memory" ||
                      b.tool === "memory_save" ||
                      b.tool === "memory_remove" ||
                      b.tool === "skill_save"),
                );
              })
            ) {
              void syncMemories(detail.bot);
              void syncMemories(SHARED_MEMORY_BOT);
            }
          } finally {
            releaseFollow?.();
          }
        },
      );
      if (!disposed && staleApprovalSync.has(jobId) && ctx["svc.demos"] && !ctx["svc.demos"].watch) {
        void refreshTask(ctx["svc.demos"], jobId);
      }
    } catch (error) {
      const cached = localState.getSnapshot().byJob.get(jobId);
      if (!disposed && cached && isRunning(cached)) updateLocal({ error: errorMessage(error) });
    } finally {
      releaseFollow?.();
    }
  };

  const refreshTask = async (
    agent: NonNullable<DemosCtx["svc.demos"]>,
    job: string,
    current: () => boolean = () => true,
  ): Promise<DemosTaskDetail | undefined> => {
    const revision = revisionId;
    const check = agentCheck;
    const existingFlight = inFlightRefreshes.get(job);
    if (existingFlight && existingFlight.revision === revision && existingFlight.check === check) {
      existingFlight.callers.add(current);
      return existingFlight.promise;
    }
    const cached = localState.getSnapshot().byJob.get(job);
    const live = Boolean(agent.watch && subscriptions.has(job) && cached);
    const hasRoutine =
      Boolean(cached?.recapProvenance) ||
      (cached?.entries?.some((e) => e.kind === "routine") ?? false) ||
      (cached?.events.some((e) => e.kind === "routine") ?? false);
    const cachedCursor = cached ? entryCursor(cached) : 0;
    const needsApprovalTailSync =
      staleApprovalSync.has(job) || cached?.state === "waiting_approval" || Boolean(findPendingDeviceWorkForSync(cached));
    const warmIncremental = Boolean(
      cached && !cached.summaryOnly && !needsApprovalTailSync && cachedCursor > 0 && !hasRoutine && turnStore.getCommitted(job),
    );
    const afterSeq = (live || warmIncremental) && !needsApprovalTailSync && cachedCursor > 0 && !hasRoutine ? cachedCursor : 0;
    const token = Symbol();
    const callers = new Set<() => boolean>([current]);
    const run = (async (): Promise<DemosTaskDetail | undefined> => {
      const releaseJob = beginLoadingJob(job);
      try {
        let remoteFailed = false;
        let fetched = await callThreadGet(agent, {
          threadId: job,
          ...(afterSeq > 0 ? { afterSeq } : {}),
          limit: 50,
        }).catch(() => {
          remoteFailed = true;
          return undefined;
        });
        if (remoteFailed) pendingWorkFailed = true;
        const preLocal = localState.getSnapshot();
        if (disposed || revision !== revisionId || check !== agentCheck || preLocal.deletedJobs.has(job)) return;
        let remote = fetched?.snapshot;
        let usedFullTailFetch = afterSeq === 0;
        const firstRemoteSeq = remote && remote.messages.length > 0 ? Number(remote.messages[0]?.seq ?? 0) : 0;
        const deltaGapped = afterSeq > 0 && !live && remote !== undefined && firstRemoteSeq > afterSeq + 1 && remote.hasMoreBefore === true;
        if (afterSeq > 0 && remote && deltaGapped) {
          const fullFetched = await callThreadGet(agent, { threadId: job, limit: 50 }).catch(() => {
            remoteFailed = true;
            return undefined;
          });
          if (remoteFailed) pendingWorkFailed = true;
          if (!fullFetched?.snapshot) {
            return localState.getSnapshot().byJob.get(job);
          }
          fetched = fullFetched;
          remote = fullFetched.snapshot;
          usedFullTailFetch = true;
        }
        const local = localState.getSnapshot();
        if (disposed || revision !== revisionId || check !== agentCheck || local.deletedJobs.has(job)) return;
        const latest = local.byJob.get(job);
        if (
          ![...callers].some((fn) => fn()) ||
          !remote ||
          remote.thread.threadId !== job ||
          remote.thread.ownerDid !== ctx.city.source.getSnapshot().me
        )
          return latest;
        if (fetched?.gapped && agent.watch && subscriptions.has(job)) return latest;

        const maxRemoteSeq = remote.messages.at(-1)?.seq !== undefined ? Number(remote.messages.at(-1)?.seq) : 0;
        const acceptedSeq = latest ? entryCursor(latest) : 0;
        const remoteCursor = Number(remote.cursor ?? 0);
        const latestCursor = latest?.eventCursor ?? 0;
        const remoteHasNewerEvent = remoteCursor > latestCursor;
        if (afterSeq > 0 && !usedFullTailFetch && remote.messages.length > 0 && maxRemoteSeq < acceptedSeq && !remoteHasNewerEvent) {
          return latest;
        }
        const remoteHasDeliverableChange =
          remote.deliverables !== undefined &&
          (remote.deliverables.length !== (latest?.deliverables.length ?? 0) ||
            remote.deliverables.some((d, i) => {
              const prev = latest?.deliverables[i];
              return !prev || prev.id !== d.id || prev.body !== d.body || (prev.blobs?.length ?? 0) !== (d.blobs?.length ?? 0);
            }));
        if (
          usedFullTailFetch &&
          live &&
          latest &&
          latestCursor > 0 &&
          remoteCursor > 0 &&
          !remoteHasNewerEvent &&
          !remoteHasDeliverableChange &&
          maxRemoteSeq <= acceptedSeq
        ) {
          return latest;
        }
        if (usedFullTailFetch) staleApprovalSync.delete(job);
        if (!needsWatch(remote.thread)) subscriptions.cancel(job);
        const detail = await applyRemoteSnapshot(job, remote, usedFullTailFetch);
        if (disposed || revision !== revisionId || check !== agentCheck) return;
        if (localState.getSnapshot().byJob.get(job) !== detail) return localState.getSnapshot().byJob.get(job);
        if (needsWatch(detail) && !subscriptions.has(job)) void followJob(job);
        return detail;
      } finally {
        if (inFlightRefreshes.get(job)?.token === token) inFlightRefreshes.delete(job);
        releaseJob();
      }
    })();
    inFlightRefreshes.set(job, { revision, check, token, callers, promise: run });
    return run;
  };

  const loadEarlier = async (job: string): Promise<boolean> => {
    const auth = requireMember();
    const agent = ctx["svc.demos"];
    if (!auth.ok || !agent || disposed) return false;
    const existing = localState.getSnapshot().byJob.get(job);
    if (!existing || existing.owner !== auth.me || existing.scope !== "self") return false;
    const committed = turnStore.getCommitted(job);
    const hasMore = committed ? committed.hasMoreBefore : Boolean(existing.hasMoreBefore);
    const beforeSeq = committed ? committed.beforeEntryId : existing.beforeEntryId;
    if (!hasMore || beforeSeq === undefined || beforeSeq <= 1) return false;
    const revision = revisionId;
    const page = await agent.call("threads-get", { threadId: job, beforeSeq, limit: 50 }).catch(() => undefined);
    if (!page || disposed || revision !== revisionId || page.thread.threadId !== job) return false;
    const pageEntries = messagesToTurnEntries(page.messages);
    const inserted = turnStore.prependEntries(job, {
      entries: pageEntries,
      hasMoreBefore: page.hasMoreBefore,
      ...(page.beforeSeq !== undefined ? { beforeEntryId: page.beforeSeq } : {}),
    });
    const latest = localState.getSnapshot().byJob.get(job);
    if (!latest) return false;
    const nextCommitted = turnStore.getCommitted(job);
    const nextEntries = nextCommitted ? nextCommitted.entries : [...pageEntries, ...(latest.entries ?? [])];
    const nextHasMore = nextCommitted ? nextCommitted.hasMoreBefore : Boolean(page.hasMoreBefore);
    const rawNextBefore = nextCommitted ? nextCommitted.beforeEntryId : page.beforeSeq;
    const nextBefore = rawNextBefore !== undefined ? Number(rawNextBefore) : undefined;
    const updated: DemosTaskDetail = {
      ...latest,
      entries: nextEntries,
      ...(nextHasMore ? { hasMoreBefore: true } : { hasMoreBefore: false }),
      ...(nextBefore !== undefined ? { beforeEntryId: nextBefore } : {}),
    };
    await upsertTask(updated, false);
    if (turnCache && inserted.length > 0) {
      void turnCache.appendEntries(auth.cityDid, job, latest.conversationId, inserted).catch(() => undefined);
    }
    return inserted.length > 0;
  };

  const openTask = async (job: string, activate: boolean, current: () => boolean = () => true): Promise<DemosTaskDetail | undefined> => {
    const auth = requireMember();
    const local = localState.getSnapshot();
    if (!auth.ok || local.deletedJobs.has(job)) return;
    const cached = local.byJob.get(job);
    if (cached && (cached.owner !== auth.me || cached.scope !== "self")) return;
    if (cached && activate) updateLocal({ activeJobId: job, activeBotId: cached.bot, scope: cached.scope, clearError: true });
    const agent = ctx["svc.demos"];
    if (!agent) return cached;
    if (cached) {
      const session = revisionId;
      const pause = isRunning(cached) && state.getSnapshot().connection === "ready" ? undefined : ctx.clock.pause;
      const raced = await raceClockPause(refreshTask(agent, job, current), pause);
      if (disposed || session !== revisionId || localState.getSnapshot().deletedJobs.has(job)) return;
      const latest = raced.ok ? raced.value : localState.getSnapshot().byJob.get(job);
      if (latest && needsWatch(latest) && !subscriptions.has(job)) void followJob(job);
      return latest;
    }
    if (activate) {
      selectionRevision++;
      updateLocal({ clearError: true });
    }
    const revision = selectionRevision;
    try {
      const detail = await refreshTask(agent, job, current);
      if (activate && detail && current() && revision === selectionRevision) {
        updateLocal({ activeJobId: job, activeBotId: detail.bot, scope: detail.scope });
      }
      return detail;
    } catch {
      return undefined;
    }
  };

  const open = async (jobId: string, output?: string): Promise<DemosTaskDetail | undefined> => {
    const auth = requireMember();
    if (!auth.ok) return undefined;
    const allowed = (task: DemosTaskDetail) => task.owner === auth.me;
    const known = localState.getSnapshot().byJob.get(jobId);
    if (known && !allowed(known)) return;
    if (output === undefined) {
      const detail = await openTask(jobId, true);
      if (!detail || !allowed(detail)) return;
      void syncMemories(detail.bot);
      void syncMemories(SHARED_MEMORY_BOT);
      return detail;
    }
    if (!output || localState.getSnapshot().deletedJobs.has(jobId)) return;
    const agent = ctx["svc.demos"];
    const task = known?.deliverables.some((item) => item.id === output)
      ? known
      : agent && (await refreshTask(agent, jobId).catch(() => undefined));
    return task && allowed(task) && task.scope === "self" && inChat(task) !== false ? task : undefined;
  };

  const resumeCachedRunningWatches = (): void => {
    if (!ctx["svc.demos"] || disposed || !requireMember().ok) return;
    for (const task of localState.getSnapshot().byJob.values())
      if (needsWatch(task) && !subscriptions.has(task.job)) void followJob(task.job);
  };

  let historyLoad: Promise<void> | undefined;
  const reconcilePendingOutbox = async (
    agent: NonNullable<DemosCtx["svc.demos"]>,
    owner: string,
    cityDid: string,
    check: number,
  ): Promise<void> => {
    const prefix = `${cityDid}:${owner}:`;
    const scopes = new Set<string>();
    for (const entry of outbox.source.getSnapshot()) {
      if (entry.scope.startsWith(prefix) && entry.delivery === "unknown") {
        scopes.add(entry.scope);
      }
    }
    if (scopes.size === 0) return;
    for (const scope of scopes) {
      if (disposed || check !== agentCheck) return;
      const outcomes = await outbox
        .reconcile<Record<string, string | number>>(scope, {
          lookupReceipt: async (entry) => {
            if ((entry.operation === "demos.send" || entry.operation === "agent.start") && !entry.meta.job) {
              return (await lookupThreadSendReceipt({
                agent,
                entry,
                owner,
                onSnapshot: async (jobId, remoteSnap, replaceEntries) => {
                  if (disposed || check !== agentCheck) return;
                  await applyRemoteSnapshot(jobId, remoteSnap, replaceEntries);
                },
              })) as import("@pol/app-kit").OutboxReceiptLookupResult<Record<string, string | number>>;
            }
            if (
              entry.operation === "demos.send" ||
              entry.operation === "demos.answer" ||
              entry.operation === "demos.device-submit" ||
              entry.operation === "demos.stop" ||
              entry.operation === "agent.say" ||
              entry.operation === "agent.approve" ||
              entry.operation === "agent.stop"
            ) {
              return (await lookupAgentJobMutationReceipt({
                agent,
                entry,
                onSnapshot: async (jobId, remoteSnap, replaceEntries) => {
                  if (disposed || check !== agentCheck) return;
                  await applyRemoteSnapshot(jobId, remoteSnap, replaceEntries);
                },
              })) as import("@pol/app-kit").OutboxReceiptLookupResult<Record<string, string | number>>;
            }
            return { found: false };
          },
        })
        .catch(() => undefined);
      if (!outcomes || disposed || check !== agentCheck) continue;
      for (const outcome of outcomes) {
        if (outcome.status === "accepted") {
          inMemoryWirePayloads.delete(`${scope}\0${outcome.requestId}`);
        }
      }
    }
  };

  const syncTasks = async (
    agent: NonNullable<DemosCtx["svc.demos"]>,
    owner: string,
    cityDid: string,
    check: number,
    wake = false,
  ): Promise<void> => {
    const current = () => !disposed && check === agentCheck;
    if (!current()) return;

    const sideTasks: Promise<unknown>[] = [];
    const runSide = (work: Promise<unknown>) => {
      sideTasks.push(work.catch(() => undefined));
    };

    runSide(reconcilePendingOutbox(agent, owner, cityDid, check));
    runSide(syncImChannelsRef());

    const curActiveBotId = state.getSnapshot().activeBot.id;
    let rosterSyncPromise: Promise<unknown> | undefined;
    if (!wake) {
      resumeCachedRunningWatches();
      const scopeKey = personalBotScopeKey(cityDid, owner);
      const initialRosterReply = probedRosterReply?.scope === scopeKey ? probedRosterReply : undefined;
      if (initialRosterReply) probedRosterReply = undefined;
      rosterSyncPromise = rosterSync.sync({ cityDid, me: owner }, initialRosterReply).catch(() => undefined);
      runSide(rosterSyncPromise);
      runSide(syncBotExtrasRef(curActiveBotId, current));
    }

    let startedActiveJob: string | undefined;
    let activeViewPromise: Promise<DemosTaskDetail | undefined> | undefined;
    let hadActiveFailure = false;
    const ensureActiveViewStarted = (jobId: string | undefined) => {
      if (!jobId || !current()) return;
      if (startedActiveJob === jobId) return;
      const cur = localState.getSnapshot();
      if (subscriptions.has(jobId) || cur.deletedJobs.has(jobId)) return;
      startedActiveJob = jobId;
      const work = refreshTask(agent, jobId)
        .then((detail) => {
          if (!detail) {
            if (current()) hadActiveFailure = true;
            return undefined;
          }
          if (current()) {
            const latestLocal = localState.getSnapshot();
            if (
              latestLocal.activeJobId === undefined &&
              detail.bot === state.getSnapshot().activeBot.id &&
              detail.owner === owner &&
              inChat(detail) !== false
            ) {
              updateLocal({ activeJobId: detail.job });
            }
          }
          return detail;
        })
        .catch(() => {
          if (current()) hadActiveFailure = true;
          return undefined;
        });
      activeViewPromise = work;
    };

    if (!wake) {
      const curLocal = localState.getSnapshot();
      const warmActiveJob = curLocal.activeJobId ?? findKnownBotJob(owner, curActiveBotId);
      const warmTask = warmActiveJob ? curLocal.byJob.get(warmActiveJob) : undefined;
      if (warmActiveJob && warmTask && !warmTask.summaryOnly && warmTask.bot === curActiveBotId) {
        ensureActiveViewStarted(warmActiveJob);
      }
    }

    const botsStatusPromise = syncBotsStatusRef()
      .then(() => {
        if (wake || !current()) return;
        const activeBotNow = state.getSnapshot().activeBot.id;
        const cur = localState.getSnapshot();
        if (cur.activeJobId !== undefined && cur.byJob.get(cur.activeJobId)?.bot === activeBotNow) return;
        const statusJob = cur.botStatuses.get(memoryScope(owner, activeBotNow))?.job;
        if (statusJob && !cur.deletedJobs.has(statusJob)) ensureActiveViewStarted(statusJob);
      })
      .catch(() => undefined);

    const botHomePromise = !wake
      ? syncBotHomeRef(curActiveBotId, false, current)
          .then((homeJob) => {
            if (!current() || !homeJob) return homeJob;
            if (state.getSnapshot().activeBot.id === curActiveBotId && !localState.getSnapshot().deletedJobs.has(homeJob)) {
              ensureActiveViewStarted(homeJob);
            }
            return homeJob;
          })
          .catch(() => undefined)
      : Promise.resolve(undefined);

    const before = localState.getSnapshot().byJob;
    const listPromise = agent.call("threads-list", { owner, limit: MAX_CACHED_TASKS_ITEMS });

    try {
      const res = await listPromise;
      if (!current()) return;
      const curSnap = localState.getSnapshot();
      const curMap = new Map(curSnap.byJob);
      let changedCount = 0;
      const urgentHydrate: string[] = [];
      const remoteHydratable = new Set<string>();

      for (const t of res.threads) {
        if (
          t.ownerDid !== owner ||
          curSnap.deletedJobs.has(t.threadId) ||
          (typeof t.botId === "string" && RETIRED_PRESET_BOT_IDS.has(t.botId))
        )
          continue;
        const existing = curMap.get(t.threadId);
        if (before.get(t.threadId) !== existing || subscriptions.has(t.threadId)) continue;
        if (existing && !existing.summaryOnly && inFlightRefreshes.has(t.threadId)) continue;
        const mappedState = mapThreadState(t.state);
        const currentDetail = existing && !existing.summaryOnly && existing.state === mappedState;
        const deviceApprovalMayHaveSettled =
          existing &&
          !existing.summaryOnly &&
          existing.state === "waiting_approval" &&
          !existing.question &&
          mappedState === "done" &&
          (Number(t.tokens) > existing.tokens ||
            Number(t.updatedAt) > Math.max(existing.updatedAt, existing.entries?.at(-1)?.at ?? existing.events.at(-1)?.at ?? 0));
        const advanced =
          currentDetail &&
          (Number(t.tokens) > existing.tokens ||
            Number(t.updatedAt) > Math.max(existing.updatedAt, existing.entries?.at(-1)?.at ?? existing.events.at(-1)?.at ?? 0));
        if ((advanced || deviceApprovalMayHaveSettled) && !needsWatch({ state: mappedState })) {
          urgentHydrate.push(t.threadId);
          continue;
        }
        const unchanged = wake && currentDetail && !advanced;
        const merged = unchanged ? existing : mergeListedThreadSummary({ summary: t, existing, cityDid });
        if (!unchanged) {
          curMap.set(t.threadId, merged);
          changedCount += 1;
        }
        if (needsWatch(merged)) {
          void followJob(t.threadId);
        } else if (existing && isRunning(existing)) {
          urgentHydrate.push(t.threadId);
        } else if (needsRemoteHydration(merged, Number(t.artifactCount), 0) || (!unchanged && t.threadId === curSnap.activeJobId)) {
          remoteHydratable.add(t.threadId);
        }
      }
      const snapBefore = state.getSnapshot();
      const nextActiveJob =
        !wake && curSnap.activeJobId === undefined
          ? [...curMap.values()]
              .filter((t) => t.bot === snapBefore.activeBot.id && t.owner === owner && (t.summaryOnly || inChat(t) !== false))
              .sort((a, b) => b.updatedAt - a.updatedAt)[0]?.job
          : undefined;
      if (!wake || changedCount > 0 || curSnap.agentKeyState === "offline") {
        updateLocal({
          byJob: curMap,
          ...(nextActiveJob !== undefined ? { activeJobId: nextActiveJob } : {}),
          ...(curSnap.agentKeyState === "offline" ? { agentKeyState: "ready" } : {}),
          clearError: true,
        });
      }

      const activeId = curSnap.activeJobId ?? nextActiveJob;
      if (activeId && !subscriptions.has(activeId) && !curSnap.deletedJobs.has(activeId)) {
        const cached = curMap.get(activeId);
        if (
          !wake ||
          remoteHydratable.has(activeId) ||
          (cached &&
            !res.threads.some((t) => t.threadId === activeId) &&
            (cached.summaryOnly || cached.state === "waiting_approval" || needsRemoteHydration(cached)))
        ) {
          ensureActiveViewStarted(activeId);
        }
      }

      await Promise.all([botsStatusPromise, botHomePromise]);
      if (!current()) return;
      if (!wake && !startedActiveJob) {
        const latestActiveBot = state.getSnapshot().activeBot.id;
        const discovered = findKnownBotJob(owner, latestActiveBot);
        if (discovered) ensureActiveViewStarted(discovered);
      }
      if (activeViewPromise) {
        await activeViewPromise;
        if (!current()) return;
      }

      updateLocal({ initialHistorySettled: true });

      const snapNow = state.getSnapshot();
      const latestMap = localState.getSnapshot().byJob;
      const preloadBudget = Math.max(0, PRELOADED_CHATS_ITEMS - (startedActiveJob ? 1 : 0));
      const preloadQueue: string[] = [];
      const pushPreload = (jobId: string | undefined) => {
        if (
          !jobId ||
          jobId === startedActiveJob ||
          preloadQueue.length >= preloadBudget ||
          preloadQueue.includes(jobId) ||
          urgentHydrate.includes(jobId)
        )
          return;
        if (subscriptions.has(jobId) || curSnap.deletedJobs.has(jobId)) return;
        preloadQueue.push(jobId);
      };

      if (!wake) {
        const hiddenSet = new Set(curSnap.hiddenBots);
        const visibleRosterIds = snapNow.bots.map((b) => b.id).filter((id) => !hiddenSet.has(id));
        const priorityBots = [
          ...new Set([
            snapNow.activeBot.id,
            ...curSnap.pinnedBots.filter((id) => visibleRosterIds.includes(id)),
            ...curSnap.botOrder.filter((id) => visibleRosterIds.includes(id)),
            ...visibleRosterIds,
          ]),
        ];

        const latestCandidatesByBot = new Map<string, DemosTaskDetail[]>();
        for (const task of [...latestMap.values()].sort(
          (a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || a.job.localeCompare(b.job),
        )) {
          if (
            task.scope !== "self" ||
            task.owner !== owner ||
            !remoteHydratable.has(task.job) ||
            (!task.summaryOnly && inChat(task) === false)
          )
            continue;
          const bucket = latestCandidatesByBot.get(task.bot) ?? [];
          bucket.push(task);
          latestCandidatesByBot.set(task.bot, bucket);
        }

        for (const botId of priorityBots) {
          if (preloadQueue.length >= preloadBudget) break;
          const head = latestCandidatesByBot.get(botId)?.[0];
          if (head) pushPreload(head.job);
        }

        if (preloadQueue.length < preloadBudget) {
          for (const botId of priorityBots) {
            if (preloadQueue.length >= preloadBudget) break;
            for (const item of latestCandidatesByBot.get(botId) ?? []) {
              if (preloadQueue.length >= preloadBudget) break;
              pushPreload(item.job);
            }
          }
        }
      }

      const toHydrate = [...new Set([...urgentHydrate.filter((id) => id !== startedActiveJob), ...preloadQueue])];
      const pending = toHydrate.values();
      let hadFailure = hadActiveFailure;
      const hydrate = async () => {
        for (const id of pending) {
          if (!current()) return;
          const cached = curMap.get(id);
          if (
            cached?.scope !== "self" ||
            cached.owner !== owner ||
            localState.getSnapshot().byJob.get(id) !== cached ||
            subscriptions.has(id)
          )
            continue;
          const refreshed = await refreshTask(agent, id).catch(() => undefined);
          if (!refreshed && current()) hadFailure = true;
        }
      };
      await Promise.all(Array.from({ length: Math.min(toHydrate.length, PRELOAD_CONCURRENCY_ITEMS) }, hydrate));
      if (rosterSyncPromise) await rosterSyncPromise;
      if (current()) updateLocal({ syncingHistory: false });
      await Promise.allSettled(sideTasks);
      if (current() && !hadFailure) {
        pendingWorkFailed = false;
        lastCompletedSyncAt = ctx.clock.now();
      }
    } catch (err) {
      pendingWorkFailed = true;
      await Promise.allSettled([botsStatusPromise, botHomePromise, ...sideTasks]);
      if (!wake && current()) updateLocal({ error: errorMessage(err), initialHistorySettled: true, syncingHistory: false });
    }
  };

  const refresh = async (): Promise<void> => {
    void listPlugins();
    const auth = requireMember();
    if (!auth.ok) return;
    const owner = auth.me;
    const check = ++agentCheck;
    const agent = ctx["svc.demos"];
    const status = agentClient.status();
    if (!agent || status.readiness === "not_found" || status.readiness === "auth_expired" || status.readiness === "forbidden") {
      updateLocal({ agentKeyState: "unknown", supportsShortTexts: false, syncingHistory: false, stateCheckInFlight: false });
      return;
    }
    if (status.readiness === "offline" || status.readiness === "unavailable") {
      updateLocal({
        ...(localState.getSnapshot().agentKeyState !== "ready" ? { agentKeyState: "offline" } : {}),
        syncingHistory: false,
        stateCheckInFlight: false,
      });
      return;
    }
    const prevKeyState = localState.getSnapshot().agentKeyState;
    if (prevKeyState !== "ready") updateLocal({ agentKeyState: "checking", syncingHistory: true, stateCheckInFlight: true });
    else updateLocal({ syncingHistory: true, stateCheckInFlight: true });
    const pending = agent.call("settings-get", {}).then(
      (reply) => {
        if (isPlainRecord(reply) && typeof reply.rosterRevision === "string" && typeof reply.rosterState === "string") {
          probedRosterReply = {
            scope: personalBotScopeKey(auth.cityDid, owner),
            revision: reply.rosterRevision,
            state: reply.rosterState,
          };
        }
        return {
          ok: true as const,
          agentKeyState: isAgentStateUnconfigured(reply) ? ("setup" as const) : ("ready" as const),
          supportsShortTexts: isPlainRecord(reply) && reply.shortTexts === true,
          maxAttachmentBytes:
            isPlainRecord(reply) && (typeof reply.maxAttachmentBytes === "number" || typeof reply.maxAttachmentBytes === "bigint")
              ? agentAttachmentMaxBytes({ maxAttachmentBytes: Number(reply.maxAttachmentBytes) })
              : AGENT_ATTACHMENT_MAX_BYTES,
          maxAttachmentChunkBytes:
            isPlainRecord(reply) && (typeof reply.maxAttachmentChunkBytes === "number" || typeof reply.maxAttachmentChunkBytes === "bigint")
              ? agentAttachmentChunkBytes({ maxAttachmentChunkBytes: Number(reply.maxAttachmentChunkBytes) })
              : undefined,
          maxAttachmentHttpStreamBytes:
            isPlainRecord(reply) &&
            (typeof reply.maxAttachmentHttpStreamBytes === "number" || typeof reply.maxAttachmentHttpStreamBytes === "bigint")
              ? Number(reply.maxAttachmentHttpStreamBytes)
              : AGENT_ATTACHMENT_HTTP_STREAM_MAX_BYTES,
          maxAttachmentInlineBytes:
            isPlainRecord(reply) &&
            (typeof reply.maxAttachmentInlineBytes === "number" || typeof reply.maxAttachmentInlineBytes === "bigint")
              ? Number(reply.maxAttachmentInlineBytes)
              : AGENT_ATTACHMENT_INLINE_MAX_BYTES,
          maxAttachments:
            isPlainRecord(reply) && (typeof reply.maxAttachments === "number" || typeof reply.maxAttachments === "bigint")
              ? agentAttachmentMaxCount({ maxAttachments: Number(reply.maxAttachments) })
              : AGENT_ATTACHMENT_MAX_COUNT,
        };
      },
      (err: unknown) => ({ ok: false as const, err }),
    );
    const apply = async (outcome: Awaited<typeof pending>) => {
      if (disposed || check !== agentCheck) return;
      if (!outcome.ok) {
        const keepReady =
          localState.getSnapshot().agentKeyState === "ready" &&
          ctx["domain.services"] !== undefined &&
          agentClient.status().readiness === "ready" &&
          !isPreWireOfflineError(outcome.err);
        updateLocal({
          ...(keepReady ? {} : { agentKeyState: "offline", supportsShortTexts: false }),
          syncingHistory: false,
          stateCheckInFlight: false,
        });
        return;
      }
      updateLocal({
        agentKeyState: outcome.agentKeyState,
        supportsShortTexts: outcome.supportsShortTexts,
        maxAttachmentBytes: outcome.maxAttachmentBytes,
        ...(outcome.maxAttachmentChunkBytes !== undefined ? { maxAttachmentChunkBytes: outcome.maxAttachmentChunkBytes } : {}),
        maxAttachmentHttpStreamBytes: outcome.maxAttachmentHttpStreamBytes,
        maxAttachmentInlineBytes: outcome.maxAttachmentInlineBytes,
        maxAttachments: outcome.maxAttachments,
        syncingHistory: true,
        stateCheckInFlight: false,
      });
      const sync = syncTasks(agent, owner, auth.cityDid, check).finally(() => {
        if (!disposed && check === agentCheck) updateLocal({ syncingHistory: false, initialHistorySettled: true });
      });
      historyLoad = sync;
      void sync
        .finally(() => {
          if (historyLoad === sync) historyLoad = undefined;
        })
        .catch(() => {});
      await raceClockPause(sync, ctx.clock.pause);
    };
    if (ctx["domain.services"] === undefined && prevKeyState !== "ready") {
      const raced = await raceClockPause(pending, ctx.clock.pause);
      if (raced.ok) return apply(raced.value);
      if (disposed || check !== agentCheck) return;
      updateLocal({ agentKeyState: "offline", supportsShortTexts: false, syncingHistory: false });
      void pending.then(apply);
      return;
    }
    return apply(await pending);
  };

  const draftsActive = async (owner: string, bot?: string) => {
    const active = (r: DemosRoutineItem) => r.owner === owner && (!bot || bot === r.bot) && r.enabled && !!draftSchedule(r.schedule);
    if ([...localState.getSnapshot().routines.values()].some(active)) return true;
    const agent = ctx["svc.demos"];
    if (!agent) return false;
    const response = await agent.call("routines-list", { owner, ...(bot ? { bot } : {}) }).catch(() => undefined);
    if (!response) return true;
    return (
      isPlainRecord(response) &&
      Array.isArray(response.routines) &&
      response.routines.some((raw) => {
        const row = parseRoutineItem(raw);
        return !!row && active(row);
      })
    );
  };

  const saveBot = async (
    input: SaveBotInput,
  ): Promise<ActionOutcome<{ readonly bot: DemosBot; readonly removed?: boolean; readonly dryRun?: boolean }>> => {
    const auth = requireMember();
    if (!auth.ok) return auth.outcome;
    const revision = revisionId;
    const targetScope: DemosScope = "self";
    if (auth.closed) {
      return {
        ok: false,
        error: {
          code: "forbidden",
          retryable: false,
          messageKey: "This city is closed to new records.",
        },
      };
    }

    const snap = state.getSnapshot();
    const requested = input.id?.trim();
    const existing = snap.bots.find((bot) => bot.id === requested);
    const deleted = snap.deletedBots.find((bot) => bot.id === requested);
    const removed = input.remove === true;
    const restoring = input.restore === true;
    const changingRoster = removed || restoring;
    const target = restoring ? deleted : existing;
    const refused = (messageKey: string): ActionOutcome<never> => ({
      ok: false,
      error: { code: "invalid", field: "id", retryable: false, messageKey },
    });
    if (input.replyMode !== undefined && (changingRoster || !localState.getSnapshot().supportsShortTexts)) {
      return { ok: false, error: { code: "invalid", field: "replyMode", retryable: false, messageKey: "Short texts are unavailable." } };
    }
    if (changingRoster) {
      const deviceOnly = target && !snap.managedBotIds.includes(target.id);
      if (!target || (removed && restoring) || deviceOnly !== Boolean(input.deviceOnly)) {
        return refused("This Bot has changed. Reopen it and try again.");
      }
      const blocked = removed ? botRemovalBlock(snap, target.id) : undefined;
      if (blocked) return refused(blocked);
    } else if (deleted || input.deviceOnly) {
      return refused("Restore this Bot before editing it.");
    }

    const now = ctx.clock.now();
    const defaultBots = DEFAULT_PERSONAL_BOTS;
    const personalGroup = localState.getSnapshot().personalBots.get(personalBotScopeKey(auth.cityDid, auth.me));
    const reserved = (id: string) =>
      id === "pol" ||
      RETIRED_PRESET_BOT_IDS.has(id) ||
      personalGroup?.has(id) === true ||
      snap.bots.some((item) => item.id === id) ||
      snap.deletedBots.some((item) => item.id === id);
    const generated = `self-${slugBotId(input.name, "bot").slice(0, 34)}-${hexId(ctx.random.bytes(12))}`;
    const id = target?.id ?? (requested ? slugBotId(requested, generated) : generated);
    if (!target && (reserved(id) || defaultBots.some((bot) => bot.id === id))) return refused("This Bot ID is already in use.");
    const plugins = input.plugins !== undefined ? cleanPluginsList(input.plugins) : (existing?.plugins ?? []);
    const replyMode = input.replyMode ?? existing?.replyMode ?? (localState.getSnapshot().supportsShortTexts ? "chat" : undefined);
    const onlyReplyMode =
      input.replyMode !== undefined &&
      existing &&
      input.name.trim() === existing.name &&
      (input.icon === undefined || input.icon === existing.icon) &&
      (input.prompt === undefined || input.prompt === existing.prompt) &&
      JSON.stringify(plugins) === JSON.stringify(existing.plugins);
    const resolvedProfile = (input.profile?.trim() ?? existing?.profile)?.slice(0, 64);
    const resolvedUses = input.uses ?? existing?.uses;
    const savedBot: DemosBot =
      changingRoster && target
        ? target
        : onlyReplyMode && existing && replyMode
          ? { ...existing, replyMode }
          : {
              id,
              ...(replyMode ? { replyMode } : {}),
              name: (input.name.trim() || existing?.name || id).slice(0, 120),
              icon: (input.icon?.trim() || existing?.icon || "seal:aegean").slice(0, 48),
              scope: targetScope,
              role: "general",
              prompt: (input.prompt ?? existing?.prompt ?? "").slice(0, 4000),
              plugins,
              ...(resolvedProfile ? { profile: resolvedProfile } : {}),
              ...(resolvedUses ? { uses: resolvedUses } : {}),
              ...preferredApps(existing?.preferredApps ?? [], existing?.plugins ?? [], plugins),
              ...(!plugins.length && (existing?.restored || existing?.plugins.length) ? { restored: true } : {}),
              updatedAt: now,
              ...(!defaultBots.some((bot) => bot.id === id) ? { custom: true } : {}),
            };
    if (input.dryRun) return { ok: true, data: { bot: savedBot, dryRun: true } };
    if (!onlyReplyMode && existing && (removed || input.plugins)) {
      const allowed = resolveBotConnectedPlugins(savedBot, snap.plugins, snap.disabledPlugins);
      if ((removed || !allowed.includes("post") || !allowed.includes("archive")) && (await draftsActive(auth.me, existing.id)))
        return refused("Pause automatic drafts first.");
      if (disposed || revision !== revisionId) return coordinatorForbiddenOutcome();
    }
    if (input.deviceOnly) {
      const key = botRemovalKey(auth.cityDid, auth.me, id);
      if (removed) await ctx.data.write(DEVICE_BOTS, key, { removed: true });
      else await ctx.data.remove(DEVICE_BOTS, key);
      if (revision !== revisionId) return coordinatorForbiddenOutcome();
      const deviceRemovals = new Set(localState.getSnapshot().deviceRemovals);
      if (removed) deviceRemovals.add(key);
      else deviceRemovals.delete(key);
      updateLocal({ deviceRemovals });
    } else {
      const record: DemosPersonalBotRecord = {
        id,
        name: savedBot.name,
        icon: savedBot.icon,
        role: savedBot.role,
        prompt: savedBot.prompt,
        plugins: savedBot.plugins,
        preferredApps: savedBot.preferredApps ?? [],
        ...(savedBot.profile ? { profile: savedBot.profile } : {}),
        ...(savedBot.uses ? { uses: savedBot.uses } : {}),
        ...(savedBot.restored ? { restored: true } : {}),
        removed,
        updatedAt: now,
      };
      await rosterSync.serial(async () => {
        if (disposed || revision !== revisionId) return;
        if (input.replyMode !== undefined) {
          const key = shortTextKey(auth.cityDid, auth.me, id);
          const enabled = input.replyMode === "messages";
          if (enabled) await ctx.data.write(DEVICE_BOTS, key, { bot: id });
          else await ctx.data.remove(DEVICE_BOTS, key);
          if (disposed || revision !== revisionId) return;
          const shortTextBots = new Set(localState.getSnapshot().shortTextBots);
          if (enabled) shortTextBots.add(id);
          else shortTextBots.delete(id);
          updateLocal({ shortTextBots });
        }
        if (onlyReplyMode) return;
        await rosterSync.saveBot(auth, record);
        if (disposed || revision !== revisionId) return;
        const scopeKey = personalBotScopeKey(auth.cityDid, auth.me);
        const nextAll = new Map(localState.getSnapshot().personalBots);
        const nextGroup = new Map(nextAll.get(scopeKey));
        nextGroup.set(id, record);
        nextAll.set(scopeKey, nextGroup);
        updateLocal({ personalBots: nextAll });
      });
      if (disposed || revision !== revisionId) return coordinatorForbiddenOutcome();
      if (!onlyReplyMode) void rosterSync.sync(auth);
    }
    if (!removed) {
      updateLocal({ activeBotId: id, clearActiveJob: existing === undefined });
    } else if ((localState.getSnapshot().activeBotId ?? snap.activeBot.id) === id) {
      writeLastActiveBot(auth.cityDid, auth.me, undefined);
      updateLocal({ clearActiveBot: true, clearActiveJob: true });
    }
    if (!removed && !onlyReplyMode) retryPendingWork();
    return { ok: true, data: { bot: savedBot, ...(removed ? { removed: true } : {}) } };
  };

  const collectGrantedPluginSchemasAndContext = async (
    grantedPlugins: readonly string[],
    includeLocalContext: boolean,
    cityDid: string,
  ): Promise<{
    readonly pluginSchemas?: string;
    readonly contextAttachments: readonly DemosAttachment[];
  }> => {
    const res = await collectGrantedPluginSchemasFromBus(ctx.commandBus, grantedPlugins, includeLocalContext, cityDid);
    mergePluginSummaries(res.updatedSummaries);
    return {
      ...(res.pluginSchemas !== undefined ? { pluginSchemas: res.pluginSchemas } : {}),
      contextAttachments: res.contextAttachments,
    };
  };

  const currentGrants = (
    botId: string,
    localOnly = false,
    web?: boolean,
    overrides?: { readonly profile?: string; readonly uses?: readonly string[] },
  ) => {
    const view = state.getSnapshot();
    const bot = view.bots.find((b) => b.id === botId);
    if (!bot) return;
    const online = !localOnly && (web ?? view.webEnabled);
    const baseUses = overrides?.uses ?? bot.uses;
    const defaultUses = online ? WITH_WEB_USES : NON_WEB_USES;
    const uses = baseUses
      ? [...new Set(baseUses.map((u) => u.trim()).filter((u) => u !== "" && (online || u !== "web")))]
      : [...defaultUses];
    const profile = overrides?.profile?.trim() || bot.profile?.trim();
    return {
      bot: bot.id,
      ...(profile ? { profile } : {}),
      plugins: [...resolveBotConnectedPlugins(bot, view.plugins, view.disabledPlugins)],
      uses,
    };
  };

  const separateAccess = (task: DemosTaskDetail) => {
    const known = jobGrants.get(task.job);
    const bot = state.getSnapshot().bots.find((b) => b.id === task.bot);
    const unknownDevice = !known?.plugins && Boolean(bot?.restored);
    return (!directChat(task) || unknownDevice) && grantsNarrowed(task);
  };

  const chatAccess = async (target: DemosTaskDetail, includeLocalContext = false) => {
    const revision = revisionId;
    const view = state.getSnapshot();
    if (pluginsLoadedBus !== ctx.commandBus || pluginsLoadedRevision !== revisionId) await ensurePluginsLoaded();
    if (revision !== revisionId || disposed) return;
    const localOnly = includeLocalContext;
    const grants = currentGrants(target.bot, localOnly);
    if (!grants || target.owner !== view.me || target.scope !== "self") return;
    const { pluginSchemas, contextAttachments } = await collectGrantedPluginSchemasAndContext(
      grants.plugins,
      includeLocalContext,
      view.city ?? "",
    );
    const direct = directChat(target);
    const current = () => {
      const latest = state.getSnapshot();
      return (
        !disposed &&
        revision === revisionId &&
        latest.me === target.owner &&
        latest.city === view.city &&
        (latest.canManageCity || latest.canUseAssistant === true) &&
        JSON.stringify(grants) === JSON.stringify(currentGrants(target.bot, localOnly))
      );
    };
    const remember = () => {
      if (direct && current()) {
        const old = jobGrants.get(target.job);
        jobGrants.set(target.job, { ...old, plugins: grants.plugins });
      }
    };
    return {
      current,
      remember,
      direct,
      contextAttachments,
      plugins: grants.plugins,
      fields: direct ? { botGrants: grants, ...(pluginSchemas !== undefined ? { pluginSchemas } : {}) } : {},
    };
  };

  const attemptedAutoClears = new Set<string>();
  const persistApprovalGrants = async (cityDid: string, me: string, additions: readonly ScopedApprovalGrant[]): Promise<void> => {
    if (!additions.length || disposed) return;
    const byId = new Map<string, ScopedApprovalGrant>();
    for (const item of localState.getSnapshot().approvalGrants) byId.set(item.id, item);
    for (const item of additions) byId.set(item.id, item);
    const items = [...byId.values()].sort((a, b) => a.createdAt - b.createdAt).slice(-MAX_APPROVAL_GRANTS);
    updateLocal({ approvalGrants: items });
    const serialized = items.map((item) => ({
      id: item.id,
      kind: item.kind,
      target: item.target,
      fingerprint: item.fingerprint,
      scope: item.scope,
      botId: item.botId,
      ...(item.roomId ? { roomId: item.roomId } : {}),
      createdAt: item.createdAt,
    }));
    await ctx.data.write(CONNECTORS_STORE_TYPE, approvalsKey(cityDid, me), { items: serialized }).catch(() => {});
    retryPendingWork();
  };

  const matchesScopedGrant = (
    grant: ScopedApprovalGrant,
    kind: "tool" | "app",
    target: string,
    fingerprint: string,
    botId: string,
    roomId: string | undefined,
  ): boolean => {
    if (grant.kind !== kind || grant.target !== target || grant.fingerprint !== fingerprint) return false;
    if (grant.scope === "assistant") return grant.botId === botId;
    return roomId !== undefined && grant.roomId === roomId;
  };

  const wakingConnections = new Set<string>();
  const resumeConnectedTask = async (task: DemosTaskDetail) => {
    const agent = ctx["svc.demos"];
    const pending = pendingInputs(task);
    if (!agent || !pending?.files.every((file) => pending.uploads.includes(file))) return;
    const revision = revisionId;
    const key = JSON.stringify([revision, task.job, pending.callId]);
    const connected = (plugins: readonly string[]) => pending.apps.every((app) => plugins.includes(app));
    if (wakingConnections.has(key) || !connected(currentGrants(task.bot)?.plugins ?? [])) return;
    const current = () => {
      const latest = localState.getSnapshot().byJob.get(task.job);
      return !disposed &&
        revisionId === revision &&
        latest?.state === "waiting_approval" &&
        latest.pending?.callId === pending.callId &&
        latest.pending.tool === "ask_owner" &&
        latest.bot === task.bot &&
        latest.owner === task.owner
        ? latest
        : undefined;
    };
    wakingConnections.add(key);
    try {
      if (task.accessError && current() === task) await upsertTask({ ...task, accessError: false }, false);
      const access = await chatAccess(task);
      if (!current()) return;
      if (!access?.direct || !access.current() || !connected(access.plugins) || separateAccess(task)) throw new Error("Access changed");
      const result = await agent.call("threads-answer", {
        requestId: newRequestId(ctx.random),
        threadId: task.job,
        questionId: pending.callId,
        answer: JSON.stringify({ accessReady: true }),
      });
      access.remember();
      const latest = current();
      if (!latest) return;
      const { pending: _pending, question: _question, accessError: _error, ...cleared } = latest;
      await upsertTask({ ...cleared, state: mapThreadState(result.state), updatedAt: ctx.clock.now() });
      if (revision === revisionId) void followJob(task.job);
    } catch {
      const latest = current();
      if (latest) await upsertTask({ ...latest, accessError: true }, false);
    } finally {
      wakingConnections.delete(key);
    }
  };

  const autoClearGrantedPrompt = async (task: DemosTaskDetail): Promise<void> => {
    const auth = requireMember();
    if (!auth.ok || disposed || task.state !== "waiting_approval" || task.owner !== auth.me || task.scope !== "self") return;
    const grants = localState.getSnapshot().approvalGrants;
    if (!grants.length) return;
    const roomId = resolveTaskRoomId(task);
    const inputs = pendingInputs(task);
    if (inputs && inputs.apps.length > 0 && inputs.files.every((file) => inputs.uploads.includes(file))) {
      const key = JSON.stringify([revisionId, task.job, inputs.callId, "app"]);
      if (attemptedAutoClears.has(key)) return;
      const snap = state.getSnapshot();
      const bot = snap.bots.find((b) => b.id === task.bot);
      if (!bot) return;
      const connectedNow = resolveBotConnectedPlugins(bot, snap.plugins, snap.disabledPlugins);
      const missingApps = inputs.apps.filter((app) => !connectedNow.includes(app));
      if (!missingApps.length) return;
      const allGranted = missingApps.every((app) =>
        grants.some((g) => matchesScopedGrant(g, "app", app, appApprovalFingerprint(app), task.bot, roomId)),
      );
      if (!allGranted) return;
      attemptedAutoClears.add(key);
      const addBotPlugins = missingApps.filter((app) => bot.restored || (bot.plugins.length > 0 && !bot.plugins.includes(app)));
      const enableDevicePlugins = missingApps.filter((app) => snap.disabledPlugins.includes(app));
      if (addBotPlugins.length > 0 && bot.plugins.length + addBotPlugins.length <= 32) {
        await saveBot({ id: bot.id, name: bot.name, plugins: [...bot.plugins, ...addBotPlugins] });
      }
      if (enableDevicePlugins.length > 0) {
        const latest = state.getSnapshot();
        await configure({ disabledPlugins: latest.disabledPlugins.filter((id) => !enableDevicePlugins.includes(id)) });
      }
      const refreshed = localState.getSnapshot().byJob.get(task.job);
      if (refreshed && refreshed.state === "waiting_approval") void resumeConnectedTask(refreshed);
      return;
    }
    if (task.pending && !task.question && canScopeToolApproval(task.pending.tool, task.pending.input)) {
      const key = JSON.stringify([revisionId, task.job, task.pending.callId, "tool"]);
      if (attemptedAutoClears.has(key)) return;
      const fp = toolApprovalFingerprint(task.pending.tool, task.pending.input);
      const granted = grants.some((g) => matchesScopedGrant(g, "tool", task.pending!.tool, fp, task.bot, roomId));
      if (!granted) return;
      attemptedAutoClears.add(key);
      await answer({ job: task.job, callId: task.pending.callId, allow: true, choice: "" });
    }
  };

  const calendar = eventSource(ctx);

  const accepted = (task: DemosTaskDetail, nextState: string): DemosTaskDetail => {
    const { pending, question, error, stopReason, draftText, live, timing, postDraftId, ...prior } = task;
    turnStore.clearLive(task.job);
    return { ...prior, state: nextState, updatedAt: ctx.clock.now() };
  };

  const blockedToken = (): ActionOutcome<never> => ({
    ok: false,
    error: { code: "invalid", retryable: false, messageKey: "Use Connect Apps to enter your Telegram token." },
  });
  const delegation = (bot: string, _text: string, explicit: readonly string[] = [], apps: readonly string[] = []) => {
    const snapshot = state.getSnapshot();
    const ids =
      !explicit.length || snapshot.scope !== "self" || !(snapshot.canManageCity || snapshot.canUseAssistant) || snapshot.cityClosed
        ? []
        : explicit;
    if (!ids.length && !apps.length) return { fields: {}, current: () => true };
    const selected = state.getSnapshot();
    const read = () => {
      const view = state.getSnapshot();
      if (
        !view.me ||
        view.me !== selected.me ||
        view.city !== selected.city ||
        view.scope !== "self" ||
        !(view.canManageCity || view.canUseAssistant) ||
        view.cityClosed ||
        !view.bots.some((b) => b.id === bot && b.scope === "self") ||
        ids.length > 3 ||
        new Set([bot, ...ids]).size !== ids.length + 1
      )
        return;
      if (apps.length) {
        const granted = currentGrants(bot)?.plugins;
        if (
          apps.length > 32 ||
          new Set(apps).size !== apps.length ||
          apps.some((id) => !/^[a-z][a-z0-9-]{0,63}$/.test(id) || !granted?.includes(id) || !view.plugins.some((entry) => entry.app === id))
        )
          return;
      }
      const peers = ids.map((id) => view.bots.find((b) => b.scope === "self" && b.id === id && !b.restored && !b.pending));
      if (peers.some((b) => !b || containsTelegramToken(b.name) || containsTelegramToken(b.prompt))) return;
      return JSON.stringify(peers.flatMap((member) => (member ? [{ id: member.id, name: member.name, instructions: member.prompt }] : [])));
    };
    const collaborators = read();
    if (!collaborators) return;
    return {
      fields: { ...(ids.length ? { collaborators } : {}), ...(apps.length ? { selectedApps: [...apps] } : {}) },
      current: () => read() === collaborators,
    };
  };
  const preflightAgentOutcome = (updateErrorOnMissing: boolean): ActionOutcome<never> | undefined => {
    if (!ctx["svc.demos"]) {
      const msg = "Cloud Agent service is not connected.";
      if (updateErrorOnMissing) updateLocal({ error: msg });
      return {
        ok: false,
        error: {
          code: "offline",
          retryable: true,
          messageKey: msg,
          ...(updateErrorOnMissing ? { nextStep: "Reconnect to the city server or enable the cloud assistant in Embassy." } : {}),
        },
      };
    }
    const status = agentClient.status();
    if (status.readiness === "offline") {
      return {
        ok: false,
        error: {
          code: "offline",
          retryable: true,
          messageKey: status.message || "You’re offline.",
        },
      };
    }
    if (status.readiness === "auth_expired" || status.readiness === "forbidden") {
      return {
        ok: false,
        error: {
          code: "forbidden",
          retryable: false,
          messageKey: status.message || "You don’t have access to this service.",
        },
      };
    }
    return undefined;
  };

  const dispatch = async (options: DispatchOptions): Promise<ActionOutcome<DispatchResult>> => {
    if (containsTelegramToken(options.ask)) return blockedToken();
    const sentAt = performance.now();
    const auth = requireMember();
    if (!auth.ok) return auth.outcome;
    const targetScope: DemosScope = "self";

    const snap = state.getSnapshot();
    const resolved = resolveBotAndOwner(options.bot);
    if (!resolved.ok) return resolved.outcome;

    const targetBot = resolved.bot;
    const role = "general" as const;
    const botId = targetBot.id;
    const peers = delegation(botId, options.fromJob ? "" : options.ask, options.collaborators, options.selectedApps);
    if (!peers || (options.fromJob && (options.collaborators?.length || options.selectedApps?.length))) return changedTask();
    const owner = resolved.owner;
    const check = agentCheck;
    const preflightFailure = preflightAgentOutcome(true);
    if (preflightFailure) return preflightFailure;
    const agent = ctx["svc.demos"];
    if (!agent) return preflightAgentOutcome(true)!;

    if (options.idempotencyKey) {
      const botScopeCheck = formatOutboxScope(auth.cityDid, auth.me, `bot:${botId}`);
      await outbox.loadScope(botScopeCheck);
      const pendingMatch = outbox.getEntry(botScopeCheck, options.idempotencyKey);
      if (
        pendingMatch &&
        (pendingMatch.operation === "demos.send" || pendingMatch.operation === "agent.start") &&
        isRetryableOutboxDelivery(pendingMatch) &&
        pendingMatch.meta.text === options.ask &&
        options.attachments === undefined
      ) {
        const replayed = await retrySubmission(pendingMatch.requestId, options.uiLang);
        if (!replayed.ok) return replayed;
        return {
          ok: true,
          data: {
            job: replayed.data.job,
            bot: botId,
            state: replayed.data.state,
            mode: "agent",
            owner,
            scope: targetScope,
            role,
          },
        };
      }
    }
    const selected = state.getSnapshot().activeBot.id === snap.activeBot.id && (!options.keepSelection || snap.activeBot.id === botId);
    if (selected) updateLocal({ activeBotId: botId, clearError: true });
    const botScope = formatOutboxScope(auth.cityDid, auth.me, `bot:${botId}`);
    let wireId: string | undefined;

    try {
      const continueBotFlag = options.continueBot ?? true;
      const localOnly = options.includeLocalPluginContext === true;
      const selection = selectionRevision;
      if (options.selectedApps?.length) {
        await listPlugins();
        if (!peers.current()) return changedGrants();
      } else if (
        localState.getSnapshot().plugins.length === 0 ||
        pluginsLoadedBus !== ctx.commandBus ||
        pluginsLoadedRevision !== revisionId
      ) {
        await ensurePluginsLoaded(localState.getSnapshot().plugins.length === 0);
      }
      const grantsOverrides =
        options.profile !== undefined || options.uses !== undefined
          ? {
              ...(options.profile !== undefined ? { profile: options.profile } : {}),
              ...(options.uses !== undefined ? { uses: options.uses } : {}),
            }
          : undefined;
      const grants = currentGrants(botId, localOnly, options.web, grantsOverrides);
      if (!grants) {
        return changedTask();
      }
      const effectivePlugins = grants.plugins;
      const { pluginSchemas, contextAttachments } = await collectGrantedPluginSchemasAndContext(
        effectivePlugins,
        options.includeLocalPluginContext === true,
        auth.cityDid,
      );
      const allAttachments: readonly DemosAttachment[] = [...(options.attachments ?? []), ...contextAttachments].slice(0, 20);
      const trimmedSoul = targetBot.prompt.trim();

      if (!state.getSnapshot().bots.some((bot) => bot.id === botId)) {
        return { ok: false, error: { code: "not_found", field: "bot", retryable: false, messageKey: "No Agent matches that identifier." } };
      }

      const grantedNow = () => {
        const view = state.getSnapshot();
        const bot = view.bots.find((b) => b.id === botId);
        if (!bot || view.me !== auth.me || view.city !== auth.cityDid || !(view.canManageCity || view.canUseAssistant)) return false;
        return JSON.stringify(grants) === JSON.stringify(currentGrants(botId, localOnly, options.web, grantsOverrides));
      };
      const feedback = options.fromJob ? undefined : cardDevice.pending(botId, "", effectivePlugins);
      const { artifactIds, inlineAttachments } = splitWireAttachments(allAttachments);
      const request = {
        owner,
        bot: botId,
        text: options.ask,
        soul: trimmedSoul,
        continueBot: continueBotFlag,
        ...(feedback ? { cardFeedback: feedback.context } : {}),
        ...(artifactIds.length > 0 ? { artifactIds } : {}),
        ...(inlineAttachments.length > 0 ? { inlineAttachments } : {}),
      };
      const canonicalPayload = {
        cityDid: auth.cityDid,
        me: auth.me,
        request,
      };
      const expectedHash = hashCommandInput(canonicalPayload);
      await outbox.loadScope(botScope);

      const explicitBaseId = options.idempotencyKey;
      const explicitWireId = explicitBaseId;
      const existingEntryForExplicit = explicitWireId !== undefined ? outbox.getEntry(botScope, explicitWireId) : undefined;
      const existingUnknown =
        explicitWireId !== undefined
          ? existingEntryForExplicit &&
            isRetryableOutboxDelivery(existingEntryForExplicit) &&
            existingEntryForExplicit.payloadHash === expectedHash
            ? existingEntryForExplicit
            : undefined
          : outbox
              .entries(botScope)
              .find(
                (e) =>
                  (e.operation === "demos.send" || e.operation === "agent.start") &&
                  isRetryableOutboxDelivery(e) &&
                  e.payloadHash === expectedHash,
              );

      const baseId =
        explicitBaseId ??
        (typeof existingUnknown?.meta.baseId === "string" ? existingUnknown.meta.baseId : undefined) ??
        `dm_${hexId(ctx.random.bytes(16))}`;
      const replyMode = existingUnknown
        ? existingUnknown.meta.replyMode === "messages"
          ? ("messages" as const)
          : undefined
        : targetBot.replyMode === "messages" && /^dm_[a-f0-9]{32}$/.test(baseId)
          ? ("messages" as const)
          : undefined;
      if (replyMode && !localState.getSnapshot().supportsShortTexts) return changedTask();
      if (disposed) throw new Error("Assistant was unloaded.");
      if (!grantedNow() || !peers.current()) {
        return changedGrants();
      }
      const resolvedWireId = existingUnknown?.requestId ?? explicitWireId ?? baseId;
      wireId = resolvedWireId;

      let explicitThreadId = typeof existingUnknown?.meta.job === "string" ? existingUnknown.meta.job : undefined;
      if (!continueBotFlag && !explicitThreadId) {
        const created = await agent.call("threads-create", {
          owner,
          bot: botId,
          isHome: false,
        });
        explicitThreadId = created.thread.threadId;
      }

      const sendWireBase = {
        ...(explicitThreadId ? { threadId: explicitThreadId } : {}),
        owner,
        bot: botId,
        text: options.ask,
        soul: trimmedSoul,
        ...(artifactIds.length > 0 ? { artifactIds } : {}),
        ...(inlineAttachments.length > 0 ? { inlineAttachments } : {}),
        ...(feedback ? { cardFeedback: feedback.context } : {}),
        ...(replyMode ? { replyMode } : {}),
      };
      const sendStart = (id: string) =>
        agent.call("threads-send", {
          requestId: id,
          ...sendWireBase,
          ...(options.uiLang ? { uiLang: options.uiLang } : {}),
        });
      type SendReply = Awaited<ReturnType<typeof sendStart>>;

      let started: SendReply | undefined;
      if (existingUnknown) {
        clearPendingTracking(botScope, resolvedWireId);
        const retried = await outbox.retry<SendReply>(botScope, resolvedWireId, {
          lookupReceipt: (entry) =>
            lookupThreadSendReceipt({
              agent,
              entry,
              owner,
              onSnapshot: async (jobId, remoteSnap, replaceEntries) => {
                await applyRemoteSnapshot(jobId, remoteSnap, replaceEntries);
              },
            }) as Promise<import("@pol/app-kit").OutboxReceiptLookupResult<SendReply>>,
          resend: sendStart,
          initialExecution: "running",
        });
        if (retried.status !== "accepted") {
          throw retried.error ?? new Error("Couldn’t send message. Try again.");
        }
        started = retried.value ?? (retried.receipt as SendReply | undefined);
      } else {
        const wireMeta = buildWireRetryMeta(botScope, resolvedWireId, sendWireBase);
        const attachmentNames = (options.attachments ?? []).map((a) => a.name).slice(0, 20);
        try {
          const submitted = await outbox.submit<SendReply>({
            scope: botScope,
            requestId: resolvedWireId,
            operation: "demos.send",
            idempotent: true,
            payload: canonicalPayload,
            meta: {
              bot: botId,
              ...(explicitThreadId ? { job: explicitThreadId } : {}),
              text: Object.keys(wireMeta).length > 0 ? options.ask : safeMetaText(options.ask),
              baseId,
              ...(replyMode ? { replyMode } : {}),
              ...(attachmentNames.length > 0 ? { attachmentNames } : {}),
              ...(options.includeLocalPluginContext ? { localContext: true } : {}),
              ...wireMeta,
            },
            preflight: () => assertServicePreflight(ctx, agentClient, "threads-send"),
            send: sendStart,
            initialExecution: "running",
          });
          clearPendingTracking(botScope, resolvedWireId);
          started = submitted.value ?? (submitted.receipt as SendReply | undefined);
        } catch (submitErr) {
          if (!existingEntryForExplicit && isDefiniteHostRefusal(submitErr)) {
            clearPendingTracking(botScope, resolvedWireId);
            await outbox.dismiss(botScope, resolvedWireId);
          }
          throw submitErr;
        }
      }
      if (!started) throw new Error("Couldn’t send message. Try again.");
      feedback?.ack();
      if (disposed) {
        return {
          ok: false,
          error: { code: "unavailable", retryable: true, messageKey: "Assistant was unloaded." },
        };
      }
      const now = ctx.clock.now();
      if (identity !== personalBotScopeKey(auth.cityDid, auth.me)) throw new Error("This conversation is unavailable.");
      const job = started.threadId;
      const mappedState = mapThreadState(started.state);
      await outbox.updateExecution(botScope, resolvedWireId, executionForJobState(mappedState));
      jobGrants.set(job, { plugins: effectivePlugins });
      if (disposed || identity !== personalBotScopeKey(auth.cityDid, auth.me)) throw new Error("This conversation is unavailable.");
      const activate = () => selectionRevision === selection && state.getSnapshot().activeBot.id === botId;
      const existing = localState.getSnapshot().byJob.get(job);
      const priorCursor = entryCursor(existing);
      if (priorCursor > 0) inFlightAfterEntryId.set(resolvedWireId, priorCursor);
      rememberTurn(job, sentAt, priorCursor);
      if (mappedState === "done") {
        await openTask(job, activate());
        inFlightAfterEntryId.delete(resolvedWireId);
      } else {
        await upsertTask(
          existing
            ? accepted(existing, mappedState)
            : {
                job,
                bot: botId,
                owner,
                scope: targetScope,
                role,
                ...(replyMode ? { replyMode } : {}),
                state: mappedState,
                ask: options.ask,
                steps: 0,
                tokens: 0,
                plan: [],
                checkpoints: [],
                deliverables: [],
                events: [],
                createdAt: now,
                updatedAt: now,
              },
        );
        updateLocal({
          ...(check === agentCheck && localState.getSnapshot().agentKeyState === "offline" ? { agentKeyState: "ready" } : {}),
          ...(activate() ? { activeJobId: job, activeBotId: botId } : {}),
        });
        void followJob(job, { queued: mappedState === "queued" });
      }
      return { ok: true, data: { job, bot: botId, state: mappedState, mode: "agent", owner, scope: targetScope, role } };
    } catch (err) {
      const current = check === agentCheck;
      const entryAfter = wireId ? outbox.getEntry(botScope, wireId) : undefined;
      const uncertain = entryAfter?.delivery === "unknown" && isLostReceiptError(err);
      const outcome = serviceActionOutcome(err, {
        dispatched: !isPreWireOfflineError(err),
        uncertain,
        ...(current ? {} : { messageOverride: "Couldn’t send message. Try again." }),
      });
      if (!disposed && current && !uncertain && state.getSnapshot().activeBot.id === botId) {
        updateLocal({ error: outcome.error.messageKey });
      }
      return outcome;
    }
  };

  const resolveTargetTask = (jobId?: string): DemosTaskDetail | undefined => {
    const auth = requireMember();
    if (!auth.ok) return undefined;
    const cur = localState.getSnapshot();
    const id = jobId ?? cur.activeJobId;
    const task = id !== undefined ? cur.byJob.get(id) : undefined;
    if (!task) return undefined;
    return task.owner === auth.me && task.scope === "self" ? task : undefined;
  };

  const wakeActiveJob = (job: string) => {
    const latest = resolveTargetTask(job);
    if (latest && needsWatch(latest)) void followJob(job);
  };

  const answer = async (input: {
    readonly choice: string;
    readonly job?: string;
    readonly callId?: string;
    readonly allow?: boolean;
    readonly skip?: boolean;
    readonly approvalScope?: ApprovalScope;
    readonly roomId?: string;
  }): Promise<ActionOutcome<{ readonly job: string; readonly callId: string; readonly allow: boolean; readonly state: string }>> => {
    const auth = requireMember();
    if (!auth.ok) return auth.outcome;
    const preflightFailure = preflightAgentOutcome(false);
    if (preflightFailure) return preflightFailure;
    const agent = ctx["svc.demos"];
    if (!agent) return preflightAgentOutcome(false)!;
    const target = resolveTargetTask(input.job);
    if (!target) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No parked question or approval request was found." },
      };
    }
    const callId = target.pending?.callId ?? target.question?.callId;
    const targetRoster = state.getSnapshot();
    if (
      !callId ||
      target.state !== "waiting_approval" ||
      (input.callId !== undefined && input.callId !== callId) ||
      !targetRoster.bots.some((b) => b.id === target.bot)
    ) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No parked question or approval request was found." },
      };
    }
    const allow = input.allow ?? true;
    const trimmedChoice = input.choice.trim();
    const isQuestion = target.pending ? target.pending.tool === "ask_owner" : target.question !== undefined;
    if (input.skip && (!isQuestion || !input.job || !input.callId || allow || trimmedChoice)) {
      return {
        ok: false,
        error: { code: "invalid", field: "callId", retryable: false, messageKey: "No parked question or approval request was found." },
      };
    }
    if (isQuestion && allow && trimmedChoice === "") {
      return {
        ok: false,
        error: {
          code: "invalid",
          field: "choice",
          retryable: false,
          messageKey: "Choose or enter an answer.",
        },
      };
    }

    let overrideInput: string | undefined;
    if (input.skip) overrideInput = JSON.stringify({ skip: true });
    else if (isQuestion) {
      if (trimmedChoice !== "") {
        overrideInput = JSON.stringify({ answer: trimmedChoice });
      }
    } else if (!allow && target.pending?.tool === "routine_save" && trimmedChoice && input.job && input.callId) {
      overrideInput = JSON.stringify({ revision: trimmedChoice });
    } else if (allow && trimmedChoice.startsWith("{")) {
      try {
        const parsed: unknown = JSON.parse(trimmedChoice);
        if (!isPlainRecord(parsed)) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "choice",
              retryable: false,
              messageKey: "Tool argument override must be a valid JSON object.",
            },
          };
        }
        overrideInput = trimmedChoice;
      } catch {
        return {
          ok: false,
          error: {
            code: "invalid",
            field: "choice",
            retryable: false,
            messageKey: "Tool argument override must be a valid JSON object.",
          },
        };
      }
    }

    let submitted: Awaited<ReturnType<typeof chatAccess>>;
    const jobScope = formatOutboxScope(auth.cityDid, auth.me, `job:${target.job}`);
    let reqId: string | undefined;
    updateLocal({ busy: true, clearError: true });
    try {
      const access = input.skip ? undefined : await chatAccess(target);
      if (!input.skip && (!access?.current() || separateAccess(target) || (allow && !isQuestion && grantsNarrowed(target))))
        return changedGrants();
      if (!isQuestion && overrideInput === undefined) submitted = access;
      if (allow && !isQuestion) {
        try {
          overrideInput = (await signRequested(ctx.store, target.pending?.input)) ?? overrideInput;
        } catch (signErr) {
          const reason = errorMessage(signErr);
          await agent
            .call("devices-submit", {
              workId: callId,
              outcome: "sign_failed",
              errorReason: reason,
              requestId: newRequestId(ctx.random),
            })
            .catch(() => undefined);
          if (!disposed) {
            updateLocal({ error: reason });
            void refreshTask(agent, target.job).then(() => wakeActiveJob(target.job));
          }
          return {
            ok: false,
            error: { code: "external_failed", retryable: false, messageKey: reason },
          };
        }
      }
      await outbox.loadScope(jobScope);
      const outboxOp = isQuestion ? "demos.answer" : "demos.device-submit";
      const approvePayload = { job: target.job, callId, allow, input: overrideInput ?? "" };
      const expectedHash = hashCommandInput(approvePayload);
      const existingUnknown = outbox
        .entries(jobScope)
        .find(
          (e) =>
            (e.operation === outboxOp || e.operation === "agent.approve") && e.delivery === "unknown" && e.payloadHash === expectedHash,
        );
      const resolvedId = existingUnknown?.requestId ?? newRequestId(ctx.random);
      reqId = resolvedId;
      const afterSeq = typeof existingUnknown?.meta.afterSeq === "number" ? existingUnknown.meta.afterSeq : entryCursor(target);

      type AnswerReply = { readonly job: string; readonly state: string };
      const sendAnswerOrDevice = async (id: string): Promise<AnswerReply> => {
        if (isQuestion) {
          const reply = await agent.call("threads-answer", {
            requestId: id,
            threadId: target.job,
            questionId: callId,
            answer: input.skip ? "" : trimmedChoice,
            ...(input.skip ? { skip: true } : {}),
          });
          return { job: reply.threadId, state: mapThreadState(reply.state) };
        }
        await agent.call("devices-submit", {
          requestId: id,
          workId: callId,
          outcome: allow ? "approved" : "declined",
          ...(overrideInput !== undefined ? { signedPayloadJson: overrideInput } : {}),
          ...(input.approvalScope ? { grantScope: input.approvalScope } : {}),
        });
        return { job: target.job, state: "running" };
      };

      let res: AnswerReply | undefined;
      if (existingUnknown) {
        const retried = await outbox.retry<AnswerReply>(jobScope, resolvedId, {
          lookupReceipt: (entry) =>
            lookupAgentJobMutationReceipt({
              agent,
              entry,
              onSnapshot: async (jobId, remoteSnap, replaceEntries) => {
                await applyRemoteSnapshot(jobId, remoteSnap, replaceEntries);
              },
            }) as Promise<import("@pol/app-kit").OutboxReceiptLookupResult<AnswerReply>>,
          resend: sendAnswerOrDevice,
          initialExecution: "running",
        });
        if (retried.status !== "accepted") throw retried.error ?? new Error("Couldn’t send message. Try again.");
        res = retried.value ?? (retried.receipt as AnswerReply | undefined);
      } else {
        try {
          const sent = await outbox.submit<AnswerReply>({
            scope: jobScope,
            requestId: resolvedId,
            operation: outboxOp,
            idempotent: true,
            payload: approvePayload,
            meta: { bot: target.bot, job: target.job, callId, allow, afterSeq },
            preflight: () => assertServicePreflight(ctx, agentClient, isQuestion ? "threads-answer" : "devices-submit"),
            send: sendAnswerOrDevice,
            initialExecution: "running",
          });
          res = sent.value ?? (sent.receipt as AnswerReply | undefined);
        } catch (submitErr) {
          if (isDefiniteHostRefusal(submitErr)) {
            await outbox.dismiss(jobScope, resolvedId);
          }
          throw submitErr;
        }
      }
      if (!res) throw new Error("Couldn’t send message. Try again.");
      await outbox.updateExecution(jobScope, resolvedId, executionForJobState(res.state));
      if (!disposed) {
        access?.remember();
        const staleDeviceWork = !isQuestion && !agent.watch ? findPendingDeviceWorkForSync(target) : undefined;
        if (staleDeviceWork) staleApprovalSync.set(target.job, staleDeviceWork);
        if (resolveTargetTask(target.job) === target) await upsertTask(accepted(target, res.state));
        if (
          allow &&
          !isQuestion &&
          target.pending &&
          canScopeToolApproval(target.pending.tool, target.pending.input) &&
          (overrideInput === undefined || canScopeToolApproval(target.pending.tool, overrideInput)) &&
          (input.approvalScope === "assistant" || input.approvalScope === "room")
        ) {
          attemptedAutoClears.add(JSON.stringify([revisionId, target.job, callId, "tool"]));
          const resolvedRoom = input.approvalScope === "room" ? resolveTaskRoomId(target, input.roomId) : undefined;
          if (input.approvalScope === "assistant" || resolvedRoom) {
            const fp = toolApprovalFingerprint(target.pending.tool, overrideInput ?? target.pending.input);
            const grantId = hashCommandInput({
              kind: "tool",
              target: target.pending.tool,
              fingerprint: fp,
              scope: input.approvalScope,
              botId: target.bot,
              roomId: resolvedRoom ?? "",
            });
            await persistApprovalGrants(auth.cityDid, auth.me, [
              {
                id: grantId,
                kind: "tool",
                target: target.pending.tool,
                fingerprint: fp,
                scope: input.approvalScope,
                botId: target.bot,
                ...(resolvedRoom ? { roomId: resolvedRoom } : {}),
                createdAt: ctx.clock.now(),
              },
            ]);
          }
        }
        if (allow && target.pending?.tool === "personal_memory") {
          void syncMemories(target.bot);
          void syncMemories(SHARED_MEMORY_BOT);
        }
        if (!input.skip || pendingInputs(target)) wakeActiveJob(target.job);
      }
      return { ok: true, data: { job: target.job, callId, allow, state: res.state } };
    } catch (err) {
      if (submitted?.current() && resolveTargetTask(target.job) === target) {
        const fetched = await callThreadGet(agent, { threadId: target.job, limit: 50 }).catch(() => undefined);
        const remote = fetched?.snapshot;
        if (
          remote?.thread.threadId === target.job &&
          remote.thread.ownerDid === auth.me &&
          remote.thread.botId === target.bot &&
          submitted.current() &&
          resolveTargetTask(target.job) === target
        ) {
          let resolvedBlock = false;
          let staleCardResolved = false;
          for (const msg of remote.messages) {
            for (const block of normalizeDemosMessageBlocks(msg.blocksJson)) {
              if (block.kind === "device_work" && block.workId === callId && block.status !== "pending") {
                staleCardResolved = true;
                if ((allow && block.status === "submitted") || (!allow && block.status === "declined")) {
                  resolvedBlock = true;
                }
              }
            }
          }
          if (resolvedBlock) {
            submitted.remember();
            const latest = await applyRemoteSnapshot(target.job, remote, false);
            if (reqId) {
              await outbox.observeEcho(jobScope, reqId, executionForJobState(latest.state), {
                job: target.job,
                state: latest.state,
              });
            }
            if (allow && target.pending?.tool === "personal_memory") {
              void syncMemories(target.bot);
              void syncMemories(SHARED_MEMORY_BOT);
            }
            wakeActiveJob(target.job);
            return { ok: true, data: { job: target.job, callId, allow, state: latest.state } };
          }
          if (staleCardResolved && isDefiniteHostRefusal(err)) {
            await applyRemoteSnapshot(target.job, remote, true);
          }
        }
      }
      const entryAfter = reqId ? outbox.getEntry(jobScope, reqId) : undefined;
      const uncertain = entryAfter?.delivery === "unknown" && isLostReceiptError(err);
      const deviceDetail =
        isPlainRecord(err) && (err.service === "demos" || err.service === "agent") && typeof err.detail === "string"
          ? err.detail
          : errorMessage(err);
      const deviceRefusal = [
        "This was already declined.",
        "This was already approved.",
        "This was already failed to sign.",
        "This request expired after 7 days without a decision.",
      ].find((text) => deviceDetail.endsWith(text));
      const customMemoryMsg =
        target.pending?.tool === "personal_memory" && !deviceRefusal
          ? "Couldn’t confirm the change. If this request is still pending, cancel it and check Memories."
          : undefined;
      const outcome = serviceActionOutcome(err, {
        dispatched: !isPreWireOfflineError(err),
        uncertain,
        ...(customMemoryMsg ? { messageOverride: customMemoryMsg } : deviceRefusal ? { messageOverride: deviceRefusal } : {}),
      });
      if (!disposed && (!uncertain || customMemoryMsg)) updateLocal({ error: outcome.error.messageKey });
      return outcome;
    } finally {
      if (!disposed) updateLocal({ busy: false });
    }
  };

  const resume = async (input: { readonly job: string; readonly seq: number }): Promise<ActionOutcome<{ job: string; state: string }>> => {
    const auth = requireMember();
    if (!auth.ok) return auth.outcome;
    const target = resolveTargetTask(input.job);
    if (!target) return { ok: false, error: { code: "not_found", retryable: false, messageKey: "No task matches that job identifier." } };
    const preflightFailure = preflightAgentOutcome(false);
    if (preflightFailure) return preflightFailure;
    const agent = ctx["svc.demos"];
    if (!agent || state.getSnapshot().mode === "none") {
      return { ok: false, error: { code: "offline", retryable: true, messageKey: "Cloud Agent service is not connected." } };
    }
    const expectedOwner = auth.me;
    const canResume = (task: DemosTaskDetail): boolean => {
      const action = recoveryFor(task);
      return action.kind === "resume" && action.seq === input.seq && (!action.after || ctx.clock.now() >= action.after);
    };
    const revision = revisionId;
    let checked: DemosTaskDetail | undefined;
    const current = (): boolean => {
      const snap = state.getSnapshot();
      const liveAuth = requireMember();
      const latest = resolveTargetTask(target.job);
      return (
        !disposed &&
        revision === revisionId &&
        liveAuth.ok &&
        (snap.canManageCity || snap.canUseAssistant === true) &&
        !snap.cityClosed &&
        snap.me === auth.me &&
        snap.city === auth.cityDid &&
        state.getSnapshot().bots.some((b) => b.id === target.bot) &&
        (latest === target ||
          (latest !== undefined &&
            checked !== undefined &&
            JSON.stringify({ ...latest, updatedAt: checked.updatedAt }) === JSON.stringify(checked)))
      );
    };
    if (separateAccess(target)) return changedGrants();
    if (!current() || state.getSnapshot().busy || target.owner !== expectedOwner) return changedTask();
    if (!canResume(target)) return { ok: false, error: { code: "invalid", retryable: false, messageKey: "This task can’t be resumed." } };
    let attempted = false;
    const jobScope = formatOutboxScope(auth.cityDid, auth.me, `job:${target.job}`);
    let reqId: string | undefined;
    updateLocal({ busy: true, clearError: true });
    try {
      const fetched = await callThreadGet(agent, { threadId: target.job, limit: 200 });
      const remote = fetched.snapshot;
      if (remote.thread.threadId !== target.job || remote.thread.ownerDid !== target.owner || remote.thread.botId !== target.bot)
        return changedTask();
      const fresh = mergeRemoteThreadSnapshot({
        jobId: target.job,
        snapshot: remote,
        existing: target,
        cityDid: auth.cityDid,
        now: ctx.clock.now(),
        replaceEntries: true,
      });
      checked = fresh;
      if (!current()) return changedTask();
      if (!canResume(fresh)) {
        await upsertTask(fresh);
        if (needsWatch(fresh)) void followJob(fresh.job);
        return changedTask();
      }
      const bot = state.getSnapshot().bots.find((b) => b.id === target.bot);
      if (!bot) return changedTask();
      const access = await chatAccess(fresh);
      if (!access?.current() || !current() || separateAccess(target) || separateAccess(fresh)) return changedGrants();
      await outbox.loadScope(jobScope);
      const resumeText = `/resume ${input.seq}`;
      const resumePayload = { job: target.job, text: resumeText };
      const expectedHash = hashCommandInput(resumePayload);
      const existingUnknown = outbox
        .entries(jobScope)
        .find(
          (e) =>
            (e.operation === "demos.send" || e.operation === "agent.say") && e.delivery === "unknown" && e.payloadHash === expectedHash,
        );
      const resolvedId = existingUnknown?.requestId ?? newRequestId(ctx.random);
      reqId = resolvedId;
      attempted = true;
      const sendResume = (id: string) =>
        agent.call("threads-send", {
          requestId: id,
          threadId: target.job,
          owner: target.owner,
          bot: target.bot,
          text: resumeText,
          soul: bot.prompt.trim(),
        });
      type ResumeReply = Awaited<ReturnType<typeof sendResume>>;
      let res: ResumeReply | undefined;
      if (existingUnknown) {
        const retried = await outbox.retry<ResumeReply>(jobScope, resolvedId, {
          lookupReceipt: (entry) =>
            lookupAgentJobMutationReceipt({
              agent,
              entry,
              onSnapshot: async (jobId, snapRemote, replaceEntries) => {
                await applyRemoteSnapshot(jobId, snapRemote, replaceEntries);
              },
            }) as Promise<import("@pol/app-kit").OutboxReceiptLookupResult<ResumeReply>>,
          resend: sendResume,
          initialExecution: "running",
        });
        if (retried.status !== "accepted") throw retried.error ?? new Error("Couldn’t resume. Check the task and try again.");
        res = retried.value ?? (retried.receipt as ResumeReply | undefined);
      } else {
        try {
          const sent = await outbox.submit<ResumeReply>({
            scope: jobScope,
            requestId: resolvedId,
            operation: "demos.send",
            idempotent: true,
            payload: resumePayload,
            meta: { bot: target.bot, job: target.job, text: resumeText, afterSeq: input.seq },
            preflight: () => assertServicePreflight(ctx, agentClient, "threads-send"),
            send: sendResume,
            initialExecution: "running",
          });
          res = sent.value ?? (sent.receipt as ResumeReply | undefined);
        } catch (submitErr) {
          if (isDefiniteHostRefusal(submitErr)) {
            await outbox.dismiss(jobScope, resolvedId);
          }
          throw submitErr;
        }
      }
      if (!res || res.threadId !== target.job) return changedTask();
      const mappedState = mapThreadState(res.state);
      await outbox.updateExecution(jobScope, resolvedId, executionForJobState(mappedState));
      if (current()) {
        access.remember();
        const { text, ...resumed } = accepted(fresh, mappedState);
        await upsertTask(resumed);
        void followJob(target.job);
      }
      return { ok: true, data: { job: res.threadId, state: mappedState } };
    } catch (err) {
      if (attempted && current()) {
        const latest = await openTask(target.job, false, current);
        if (
          latest?.job === target.job &&
          latest.owner === target.owner &&
          latest.bot === target.bot &&
          (latest.entries ?? []).some(
            (e) => e.kind === "user" && e.entryId > input.seq && Boolean(e.data && parseEventJson(e.data)?.resumeSeq === input.seq),
          )
        ) {
          if (reqId) {
            await outbox.observeEcho(jobScope, reqId, executionForJobState(latest.state), {
              job: target.job,
              state: latest.state,
            });
          }
          return { ok: true, data: { job: target.job, state: latest.state } };
        }
      }
      const reason = errorMessage(err);
      const detail =
        isPlainRecord(err) && (err.service === "demos" || err.service === "agent") && typeof err.detail === "string" ? err.detail : reason;
      const refusal = ["This task has changed. Open it again.", "This task can’t be resumed."].find((text) => detail.endsWith(text));
      const known = refusal ?? agentLimitMessage(err) ?? (cloudSetupIssue(reason) ? reason : undefined);
      if (known) {
        return {
          ok: false,
          error: { code: "external_failed", retryable: false, messageKey: known },
        };
      }
      const entryAfter = reqId ? outbox.getEntry(jobScope, reqId) : undefined;
      return serviceActionOutcome(err, {
        dispatched: attempted && !isPreWireOfflineError(err),
        uncertain: entryAfter?.delivery === "unknown" && isLostReceiptError(err),
        messageOverride: "Couldn’t resume. Check the task and try again.",
      });
    } finally {
      if (!disposed) updateLocal({ busy: false });
    }
  };

  const steer = async (input: {
    readonly collaborators?: readonly string[];
    readonly selectedApps?: readonly string[];
    readonly text: string;
    readonly uiLang?: string;
    readonly job?: string;
    readonly draftRef?: DemosDraftRef;
    readonly attachments?: readonly DemosAttachment[];
    readonly includeLocalPluginContext?: boolean;
    readonly idempotencyKey?: string;
  }): Promise<ActionOutcome<{ readonly sent: boolean; readonly job: string; readonly state: string }>> => {
    if (containsTelegramToken(input.text)) return blockedToken();
    const sentAt = performance.now();
    const auth = requireMember();
    if (!auth.ok) return auth.outcome;
    const target = resolveTargetTask(input.job);
    if (!target) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No active task to steer." },
      };
    }

    const preflightFailure = preflightAgentOutcome(false);
    if (preflightFailure) return preflightFailure;
    const agent = ctx["svc.demos"];
    if (!agent) return preflightAgentOutcome(false)!;

    if (input.idempotencyKey) {
      const jobScopeCheck = formatOutboxScope(auth.cityDid, auth.me, `job:${target.job}`);
      await outbox.loadScope(jobScopeCheck);
      const pendingMatch = outbox.getEntry(jobScopeCheck, input.idempotencyKey);
      if (
        pendingMatch &&
        (pendingMatch.operation === "demos.send" || pendingMatch.operation === "agent.say") &&
        isRetryableOutboxDelivery(pendingMatch) &&
        pendingMatch.meta.text === input.text &&
        input.attachments === undefined
      ) {
        const replayed = await retrySubmission(pendingMatch.requestId, input.uiLang);
        if (!replayed.ok) return replayed;
        return { ok: true, data: { sent: true, job: replayed.data.job, state: replayed.data.state } };
      }
    }

    const targetBot = state.getSnapshot().bots.find((b) => b.id === target.bot);
    if (!targetBot)
      return { ok: false, error: { code: "not_found", field: "bot", retryable: false, messageKey: "No Agent matches that identifier." } };

    const peers = delegation(target.bot, input.text, input.collaborators, input.selectedApps);
    if (!peers) return changedTask();
    const expectedOwner = auth.me;
    const draftUnavailable = {
      ok: false,
      error: { code: "invalid", retryable: false, messageKey: "This draft is unavailable. Reopen it to continue." },
    } as const;
    const selected = input.draftRef && selectedDraft(target, resolveTargetTask(input.draftRef.job), input.draftRef);
    if (input.draftRef) {
      if (input.includeLocalPluginContext || target.owner !== expectedOwner || !selected) return draftUnavailable;
      if ((input.attachments?.length ?? 0) >= 20)
        return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Remove a file to include this draft." } };
    }

    const isMidRun = isRunning(target);
    const staleApprovalBeforeSend = findPendingDeviceWorkForSync(target);
    const jobScope = formatOutboxScope(auth.cityDid, auth.me, `job:${target.job}`);
    let reqId: string | undefined;
    updateLocal({ clearError: true });
    try {
      if (input.selectedApps?.length) {
        await listPlugins();
        if (!peers.current()) return changedGrants();
      }
      const access = await chatAccess(target, input.includeLocalPluginContext);
      if (!access?.current()) {
        return changedGrants();
      }
      const { plugins: effectivePlugins, contextAttachments } = access;
      const allAttachments: DemosAttachment[] = [...(input.attachments ?? []), ...contextAttachments].slice(0, 20);
      const trimmedSoul = targetBot.prompt.trim();

      if (input.draftRef) {
        const ref = input.draftRef;
        if (allAttachments.length >= 20) {
          return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Remove a file to include this draft." } };
        }
        const fetched = await callThreadGet(agent, { threadId: ref.job, limit: 200 });
        const remote = fetched.snapshot;
        if (
          disposed ||
          remote.thread.threadId !== ref.job ||
          remote.thread.ownerDid !== target.owner ||
          remote.thread.botId !== target.bot ||
          state.getSnapshot().me !== auth.me ||
          resolveTargetTask(target.job) !== target
        ) {
          return draftUnavailable;
        }
        const fresh = mergeRemoteThreadSnapshot({
          jobId: ref.job,
          snapshot: remote,
          cityDid: auth.cityDid,
          now: ctx.clock.now(),
          replaceEntries: true,
        });
        const draft = selectedDraft(target, fresh, ref);
        if (!draft || !selected || draft.kind !== selected.kind || isGardenSite(selected) !== isGardenSite(draft)) {
          return draftUnavailable;
        }
        if (isGardenSite(draft)) {
          const blobs = gardenBlobs(draft);
          const files = blobs && gardenAttachments(blobs.map((b) => ({ path: b.path, mime: b.mime, cid: b.cid })));
          if (
            !files ||
            !effectivePlugins.includes("garden") ||
            files.length + allAttachments.length > 20 ||
            hashCommandInput({ blobs: draft.blobs }) !== hashCommandInput({ blobs: selected.blobs })
          ) {
            return draftUnavailable;
          }
          allAttachments.unshift(...files);
        } else {
          const routineTriggerData =
            fresh.recapProvenance?.triggerJson ??
            fresh.entries?.findLast((e) => e.kind === "routine")?.data ??
            fresh.events.findLast((e) => e.kind === "routine")?.data;
          const routineRecap = routineTriggerData ? recapSource(routineTriggerData) : undefined;
          const text = deliverableToMarkdown(draft, {
            frontmatter: true,
            hasRoutineRecap: Boolean(routineRecap),
            ...(routineRecap?.event ? { defaultEventRef: routineRecap.event } : {}),
          });
          if (text.length > 200_000) {
            return {
              ok: false,
              error: {
                code: "invalid",
                retryable: false,
                messageKey: "This draft is too long to attach. Quote the passage you want to edit.",
              },
            };
          }
          allAttachments.unshift({ name: "Selected-draft.md", mime: "text/plain", text });
        }
      }

      if (!access.direct || separateAccess(target)) {
        if (hasOpenTask(target.state) && separateAccess(target)) return changedGrants();
        if (!access.current()) return changedGrants();
        const next = await dispatch({
          bot: target.bot,
          ask: input.text,
          ...(input.collaborators?.length ? { collaborators: input.collaborators } : {}),
          ...(input.selectedApps?.length ? { selectedApps: input.selectedApps } : {}),
          continueBot: false,
          ...(input.includeLocalPluginContext ? { web: false } : {}),
          keepSelection: true,
          ...(input.uiLang ? { uiLang: input.uiLang } : {}),
          attachments: allAttachments,
        });
        return next.ok ? { ok: true, data: { sent: true, job: next.data.job, state: next.data.state } } : next;
      }
      if (!access.current()) {
        return changedGrants();
      }
      if (separateAccess(target) || !access.current()) {
        return changedGrants();
      }
      if (!peers.current()) return changedTask();
      let feedback = cardDevice.pending(target.bot, target.job, effectivePlugins);
      let eventContext: string | undefined;
      if (
        !feedback &&
        target.state === "done" &&
        !input.draftRef &&
        !peers.fields.collaborators &&
        !allAttachments.length &&
        asksAboutReceipt(input.text, input.selectedApps) &&
        effectivePlugins.includes("events")
      ) {
        const latest = () => latestEventReceipt(state.getSnapshot(), target.bot, target.job);
        const receipt = latest();
        if (receipt) {
          const revision = selectionRevision;
          const current = () => revision === selectionRevision && access.current() && peers.current() && latest() === receipt;
          eventContext = await readEventReceipt(ctx, auth.cityDid, receipt, current).catch(() => undefined);
          if (!current() || separateAccess(target)) return changedGrants();
          feedback = cardDevice.pending(target.bot, target.job, effectivePlugins);
        }
      }
      const interactionContext = feedback?.context ?? eventContext;
      const shortTexts = targetBot.replyMode === "messages" && localState.getSnapshot().supportsShortTexts;
      const targetHasRoutine =
        Boolean(target.recapProvenance) ||
        (target.entries?.some((e) => e.kind === "routine") ?? false) ||
        target.events.some((event) => event.kind === "routine");
      const { artifactIds, inlineAttachments } = splitWireAttachments(allAttachments);
      const sayWireBase = {
        ...(shortTexts && !targetHasRoutine ? { replyMode: "messages" as const } : {}),
        ...(interactionContext ? { cardFeedback: interactionContext } : {}),
        threadId: target.job,
        owner: target.owner,
        bot: target.bot,
        text: input.text,
        soul: trimmedSoul,
        ...(artifactIds.length > 0 ? { artifactIds } : {}),
        ...(inlineAttachments.length > 0 ? { inlineAttachments } : {}),
      };
      await outbox.loadScope(jobScope);
      const canonicalSayPayload = {
        job: target.job,
        text: input.text,
        attachments: allAttachments.map((att) => ({
          name: att.name,
          mime: att.mime,
          artifactId: att.artifactId ?? att.uploadId ?? "",
          cid: att.cid ?? "",
          ...(att.text !== undefined ? { textHash: hashCommandInput({ text: att.text }) } : {}),
          ...(att.base64 !== undefined ? { base64Hash: hashCommandInput({ base64: att.base64 }) } : {}),
        })),
      };
      const expectedSayHash = hashCommandInput(canonicalSayPayload);
      const existingByKey = input.idempotencyKey ? outbox.getEntry(jobScope, input.idempotencyKey) : undefined;
      const existingUnknown =
        input.idempotencyKey !== undefined
          ? existingByKey && isRetryableOutboxDelivery(existingByKey) && existingByKey.payloadHash === expectedSayHash
            ? existingByKey
            : undefined
          : outbox
              .entries(jobScope)
              .find(
                (e) =>
                  (e.operation === "demos.send" || e.operation === "agent.say") &&
                  isRetryableOutboxDelivery(e) &&
                  e.payloadHash === expectedSayHash,
              );
      const resolvedId = existingUnknown?.requestId ?? input.idempotencyKey ?? newRequestId(ctx.random);
      reqId = resolvedId;
      const afterSeq = typeof existingUnknown?.meta.afterSeq === "number" ? existingUnknown.meta.afterSeq : entryCursor(target);

      const sendSay = (id: string) =>
        agent.call("threads-send", {
          requestId: id,
          ...sayWireBase,
          ...(input.uiLang ? { uiLang: input.uiLang } : {}),
        });
      type SayReply = Awaited<ReturnType<typeof sendSay>>;

      let res: SayReply | undefined;
      let recoveredFromReceipt = false;
      if (existingUnknown) {
        clearPendingTracking(jobScope, resolvedId);
        const retried = await outbox.retry<SayReply>(jobScope, resolvedId, {
          lookupReceipt: (entry) =>
            lookupAgentJobMutationReceipt({
              agent,
              entry,
              onSnapshot: async (jobId, remoteSnap, replaceEntries) => {
                await applyRemoteSnapshot(jobId, remoteSnap, replaceEntries);
              },
            }) as Promise<import("@pol/app-kit").OutboxReceiptLookupResult<SayReply>>,
          resend: sendSay,
          initialExecution: "running",
        });
        if (retried.status !== "accepted") throw retried.error ?? new Error("Couldn’t send message. Try again.");
        res = retried.value ?? (retried.receipt as SayReply | undefined);
        recoveredFromReceipt = retried.recovered;
      } else {
        const wireMeta = buildWireRetryMeta(jobScope, resolvedId, sayWireBase);
        const visibleAttNames = [...(input.draftRef ? ["Selected-draft.md"] : []), ...(input.attachments ?? []).map((a) => a.name)].slice(
          0,
          20,
        );
        try {
          const sent = await outbox.submit<SayReply>({
            scope: jobScope,
            requestId: resolvedId,
            operation: "demos.send",
            idempotent: true,
            payload: canonicalSayPayload,
            meta: {
              bot: target.bot,
              job: target.job,
              text: Object.keys(wireMeta).length > 0 ? input.text : safeMetaText(input.text),
              afterSeq,
              ...(visibleAttNames.length > 0 ? { attachmentNames: visibleAttNames } : {}),
              ...(input.includeLocalPluginContext ? { localContext: true } : {}),
              ...wireMeta,
            },
            preflight: () => assertServicePreflight(ctx, agentClient, "threads-send"),
            send: sendSay,
            initialExecution: "running",
          });
          clearPendingTracking(jobScope, resolvedId);
          res = sent.value ?? (sent.receipt as SayReply | undefined);
        } catch (submitErr) {
          if (!existingByKey && isDefiniteHostRefusal(submitErr)) {
            clearPendingTracking(jobScope, resolvedId);
            await outbox.dismiss(jobScope, resolvedId);
          }
          throw submitErr;
        }
      }
      if (!res) throw new Error("Couldn’t send message. Try again.");
      if (disposed || identity !== personalBotScopeKey(auth.cityDid, auth.me)) return changedTask();
      const resJob = res.threadId;
      const mappedState = mapThreadState(res.state);
      await outbox.updateExecution(jobScope, resolvedId, executionForJobState(mappedState));
      feedback?.ack();
      const priorCursor = resJob === target.job ? entryCursor(target) : 0;
      if (priorCursor > 0 && !(recoveredFromReceipt && !needsWatch({ state: mappedState }))) {
        inFlightAfterEntryId.set(resolvedId, priorCursor);
      }
      if (!isMidRun && !recoveredFromReceipt) rememberTurn(resJob, sentAt, priorCursor);
      if (!agent.watch && staleApprovalBeforeSend) staleApprovalSync.set(resJob, staleApprovalBeforeSend);
      if (recoveredFromReceipt) {
        access.remember();
        if (target.state === "waiting_approval" || staleApprovalBeforeSend) void refreshTask(agent, resJob);
        if (needsWatch({ state: mappedState })) void followJob(resJob, { queued: mappedState === "queued" });
      } else if (resJob !== target.job) {
        const activate = state.getSnapshot().activeBot.id === target.bot;
        if (!(await openTask(resJob, activate))) void followJob(resJob);
      } else {
        access.remember();
        if (resolveTargetTask(target.job) === target && mappedState !== target.state) await upsertTask(accepted(target, mappedState));
        if (mappedState !== "queued" && needsWatch({ state: mappedState })) wakeActiveJob(target.job);
        else void followJob(target.job, { queued: mappedState === "queued" });
      }
      return { ok: true, data: { sent: true, job: resJob, state: mappedState } };
    } catch (err) {
      const entryAfter = reqId ? outbox.getEntry(jobScope, reqId) : undefined;
      const uncertain = entryAfter?.delivery === "unknown" && isLostReceiptError(err);
      const sendDetail =
        isPlainRecord(err) && (err.service === "demos" || err.service === "agent") && typeof err.detail === "string"
          ? err.detail
          : errorMessage(err);
      const sendRefusal = [
        "There are multiple pending approvals for this assistant in this thread. Handle the other pending approvals first, then try again.",
        "An approval signature is currently being processed. Wait for it to finish, then try again.",
        "Pending approval state changed. Try again.",
      ].find((text) => sendDetail.endsWith(text));
      const outcome = serviceActionOutcome(err, {
        dispatched: !isPreWireOfflineError(err),
        uncertain,
        ...(sendRefusal ? { messageOverride: sendRefusal } : {}),
      });
      if (!disposed && !uncertain) updateLocal({ error: outcome.error.messageKey });
      return outcome;
    }
  };

  const checkpoints = async (
    jobId?: string,
  ): Promise<ActionOutcome<{ readonly job?: string; readonly checkpoints: readonly DemosCheckpoint[] }>> => {
    if (!requireMember().ok) return coordinatorForbiddenOutcome();
    const job = jobId ?? localState.getSnapshot().activeJobId;
    if (job === undefined) return { ok: true, data: { checkpoints: [] } };
    const cached = resolveTargetTask(job);
    const task = cached && subscriptions.has(job) ? cached : await openTask(job, false);
    if (!task) return { ok: false, error: { code: "not_found", retryable: false, messageKey: "No task matches that job identifier." } };
    return { ok: true, data: { job, checkpoints: task.checkpoints } };
  };

  const restore = async (_input: {
    readonly seq: number;
    readonly ask?: string;
    readonly job?: string;
  }): Promise<ActionOutcome<{ readonly job: string; readonly restoredSeq: number; readonly state: string }>> => {
    const auth = requireMember();
    if (!auth.ok) return auth.outcome;
    return {
      ok: false,
      error: { code: "unavailable", retryable: false, messageKey: "Unavailable" },
    };
  };

  const branchCheckpoint = async (input: {
    readonly seq: number;
    readonly ask: string;
    readonly uiLang?: string;
    readonly job?: string;
    readonly bot?: string;
  }): Promise<ActionOutcome<DispatchResult>> => {
    const auth = requireMember();
    if (!auth.ok) return auth.outcome;
    const target = resolveTargetTask(input.job);
    if (!target) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No task or checkpoint matches that identifier." },
      };
    }
    return dispatch({
      ask: input.ask,
      ...(input.uiLang && { uiLang: input.uiLang }),
      bot: input.bot?.trim() || target.bot,
      fromJob: target.job,
      fromCheckpoint: input.seq,
      continueBot: true,
    });
  };

  const {
    syncBotsStatus,
    syncBotHome,
    syncBotExtras,
    syncBotBrain,
    syncMemories,
    saveMemory,
    deleteMemory,
    saveRoutine,
    deleteRoutine,
    runRoutine,
    syncImChannels,
    guideChannel,
    confirmChannel,
    connectChannel,
    toggleChannel,
    disconnectChannel,
  } = createBrainOperations({
    ctx,
    selectionRevision: () => selectionRevision,
    isDisposed: () => disposed,
    session: () => revisionId,
    plugins: (bot) => resolveBotConnectedPlugins(bot, state.getSnapshot().plugins, state.getSnapshot().disabledPlugins),
    getLocal: () => localState.getSnapshot(),
    updateLocal,
    resolveScopeOwner,
    resolveCityOwner,
    resolveBotAndOwner,
    openTask,
    dispatch,
  });
  syncBotsStatusRef = syncBotsStatus;
  syncBotHomeRef = syncBotHome;
  syncBotExtrasRef = syncBotExtras;
  syncBotBrainRef = syncBotBrain;
  syncImChannelsRef = () => syncImChannels({ scope: "self" });

  const executeAction = async (
    input: RunPluginActionInput,
    file?: Parameters<CardBridge["upload"]>[1],
  ): Promise<ActionOutcome<RunPluginActionResult>> => {
    const auth = requireMember();
    if (!auth.ok) return auth.outcome;
    return executeGrantedPluginAction({
      ...(file ? { file } : {}),
      ctx,
      outbox,
      snapshot: () => state.getSnapshot(),
      input,
      resolveTargetTask,
      onLocalReceipt: recordLocalReceiptInState,
    });
  };

  const cardDevice = deviceCards(cardQueue, () => state.getSnapshot(), ctx.commandBus, executeAction);
  const runAction = (input: RunPluginActionInput) => cardDevice.submit(input);
  const readDeck: NonNullable<DemosModel["readDeck"]> = async (job, deliverableId, cid) => {
    const ownsDeck = () => {
      const task = disposed ? undefined : resolveTargetTask(job);
      const draft = task?.deliverables.find((d) => d.id === deliverableId);
      return draft && archiveDeckCid(draft) === cid;
    };
    if (!cid || !ownsDeck()) return;
    const bytes = await ctx.files.read(cid);
    return ownsDeck() ? bytes : undefined;
  };
  let renderer: SlideSource["open"] | undefined;
  const adopt = async (input: {
    readonly deliverableId: string;
    readonly target?: AdoptTarget;
    readonly job?: string;
    readonly editedText?: string;
  }): Promise<ActionOutcome<AdoptResult>> => {
    const auth = requireMember();
    if (!auth.ok) return auth.outcome;
    let task = resolveTargetTask(input.job);
    if (!task && input.job !== undefined && ctx["svc.demos"] !== undefined) {
      task = await openTask(input.job, false);
    }
    if (!task) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No deliverable matches that identifier." },
      };
    }
    const deliverable = task.deliverables.find((d) => d.id === input.deliverableId);
    if (!deliverable) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No deliverable matches that identifier." },
      };
    }
    const effectiveDeliverable = input.editedText !== undefined ? applyEditedDeliverableText(deliverable, input.editedText) : deliverable;
    const bundledSources =
      input.target === "archive_item" && deliverable.kind === "post_article" ? workEditionsOf(task.deliverables, deliverable) : [];
    const expectedDrafts = bundledSources.length > 1 ? bundledSources : [deliverable];
    const open = renderer;
    const bus = ctx.commandBus;
    const outcome = await adoptDeliverable({
      canUseAssistant: auth.canUseAssistant,
      ...(open && bus
        ? {
            slides: {
              read: (cid) => readDeck(task.job, deliverable.id, cid),
              open,
              async store(image) {
                const result = await bus.invoke("post", "uploadMedia", { ...image, mime: "image/jpeg" });
                return result.ok ? result.data : undefined;
              },
            },
          }
        : {}),
      store: ctx.store,
      data: ctx.data,
      outbox,
      files: ctx.files,
      ...(bus ? { commandBus: bus } : {}),
      city: ctx.city.source.getSnapshot(),
      now: ctx.clock.now(),
      task,
      deliverable: effectiveDeliverable,
      expectedSource: deliverable,
      stillAllowed: () => {
        const current = requireMember();
        const latest = resolveTargetTask(task.job);
        return (
          current.ok &&
          current.me === auth.me &&
          current.cityDid === auth.cityDid &&
          current.closed === auth.closed &&
          current.canUseAssistant &&
          latest?.state === task.state &&
          latest.owner === task.owner &&
          latest.scope === task.scope &&
          expectedDrafts.every(
            (expected) =>
              hashCommandInput({ draft: latest.deliverables.find((item) => item.id === expected.id) }) ===
              hashCommandInput({ draft: expected }),
          )
        );
      },
      onLocalReceipt: recordLocalReceiptInState,
      ...(input.target !== undefined ? { target: input.target } : {}),
    });
    if (outcome.ok && effectiveDeliverable !== deliverable) {
      const latest = resolveTargetTask(task.job);
      if (latest) {
        await upsertTask({
          ...latest,
          deliverables: latest.deliverables.map((d) => (d.id === deliverable.id ? effectiveDeliverable : d)),
        });
      }
    }
    if (outcome.ok && outcome.data.target === "post_draft" && bus) {
      if (ctx["domain.post"] !== undefined || (await bus.describeApp("post").catch(() => undefined)) !== undefined) {
        await bus.invoke("post", "syncRecaps", {}).catch(() => undefined);
      }
    }
    return outcome;
  };

  const stop = async (
    jobId?: string,
  ): Promise<ActionOutcome<{ readonly stopped: boolean; readonly job: string; readonly state: string }>> => {
    const auth = requireMember();
    if (!auth.ok) return auth.outcome;
    const preflightFailure = preflightAgentOutcome(false);
    if (preflightFailure) return preflightFailure;
    const agent = ctx["svc.demos"];
    if (!agent) return preflightAgentOutcome(false)!;
    const target = resolveTargetTask(jobId);
    if (!target) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No active task to stop." },
      };
    }
    subscriptions.cancel(target.job);
    const session = revisionId;
    const optimisticStopped: DemosTaskDetail = {
      ...accepted(target, "stopped"),
      stopReason: "stopped by user",
    };
    let expected: DemosTaskDetail = optimisticStopped;
    await upsertTask(optimisticStopped);
    const current = () =>
      !disposed && session === revisionId && !subscriptions.has(target.job) && resolveTargetTask(target.job) === expected;
    const jobScope = formatOutboxScope(auth.cityDid, auth.me, `job:${target.job}`);
    let reqId: string | undefined;
    try {
      await outbox.loadScope(jobScope);
      const afterSeq = entryCursor(target);
      const stopPayload = { job: target.job, afterSeq };
      const expectedHash = hashCommandInput(stopPayload);
      const existingUnknown = outbox
        .entries(jobScope)
        .find(
          (e) =>
            (e.operation === "demos.stop" || e.operation === "agent.stop") && e.delivery === "unknown" && e.payloadHash === expectedHash,
        );
      const resolvedId = existingUnknown?.requestId ?? newRequestId(ctx.random);
      reqId = resolvedId;

      const sendStop = (id: string) => agent.call("threads-stop", { requestId: id, threadId: target.job });
      type StopReply = Awaited<ReturnType<typeof sendStop>>;

      let res: StopReply | undefined;
      if (existingUnknown) {
        const retried = await outbox.retry<StopReply>(jobScope, resolvedId, {
          lookupReceipt: (entry) =>
            lookupAgentJobMutationReceipt({
              agent,
              entry,
              onSnapshot: async (id, remoteSnap, replaceEntries) => {
                await applyRemoteSnapshot(id, remoteSnap, replaceEntries);
              },
            }) as Promise<import("@pol/app-kit").OutboxReceiptLookupResult<StopReply>>,
          resend: sendStop,
          initialExecution: "completed",
        });
        if (retried.status !== "accepted") throw retried.error ?? new Error("Couldn’t send message. Try again.");
        res = retried.value ?? (retried.receipt as StopReply | undefined);
      } else {
        try {
          const sent = await outbox.submit<StopReply>({
            scope: jobScope,
            requestId: resolvedId,
            operation: "demos.stop",
            idempotent: true,
            payload: stopPayload,
            meta: { bot: target.bot, job: target.job, afterSeq },
            preflight: () => assertServicePreflight(ctx, agentClient, "threads-stop"),
            send: sendStop,
            initialExecution: "completed",
          });
          res = sent.value ?? (sent.receipt as StopReply | undefined);
        } catch (submitErr) {
          if (isDefiniteHostRefusal(submitErr)) {
            await outbox.dismiss(jobScope, resolvedId);
          }
          throw submitErr;
        }
      }
      if (!res) throw new Error("Couldn’t send message. Try again.");
      const mappedStopState = mapThreadState(res.state);
      if (current()) {
        const next = {
          ...accepted(target, mappedStopState),
          ...(mappedStopState === "stopped" ? { stopReason: "stopped by user" } : {}),
        };
        expected = next;
        await upsertTask(next);
        if (current()) {
          updateLocal({ clearError: true });
          void followJob(target.job);
        }
      }
      return { ok: true, data: { stopped: true, job: target.job, state: mappedStopState } };
    } catch (err) {
      const entryAfter = reqId ? outbox.getEntry(jobScope, reqId) : undefined;
      const uncertain = entryAfter?.delivery === "unknown" && isLostReceiptError(err);
      const outcome = serviceActionOutcome(err, {
        dispatched: !isPreWireOfflineError(err),
        uncertain,
      });
      if (current()) {
        await upsertTask(target);
        if (!uncertain) updateLocal({ error: outcome.error.messageKey });
        void followJob(target.job);
      }
      return outcome;
    }
  };

  const remove = async (
    jobId: string,
    dryRun?: boolean,
  ): Promise<ActionOutcome<{ readonly removed: boolean; readonly job: string; readonly dryRun?: boolean }>> => {
    const auth = requireMember();
    if (!auth.ok) return auth.outcome;
    const target = resolveTargetTask(jobId);
    if (!target) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No cached task matches that job identifier." },
      };
    }
    const cur = localState.getSnapshot();
    if (dryRun === true) {
      return { ok: true, data: { removed: false, job: jobId, dryRun: true } };
    }
    subscriptions.cancel(jobId);
    staleApprovalSync.delete(jobId);
    turnStore.deleteJob(jobId);
    void turnCache?.deleteJob(auth.cityDid, jobId).catch(() => undefined);
    const now = ctx.clock.now();
    const nextMap = new Map(cur.byJob);
    nextMap.delete(jobId);

    const rawDeleted = new Map(cur.deletedJobs);
    rawDeleted.set(jobId, now);
    const nextDeleted = boundDeletedMap(rawDeleted.entries());

    updateLocal({
      byJob: nextMap,
      deletedJobs: nextDeleted,
      ...(cur.activeJobId === jobId ? { clearActiveJob: true } : {}),
    });
    writeDeletedJobs(auth.cityDid, auth.me, nextDeleted);
    return { ok: true, data: { removed: true, job: jobId } };
  };

  const configure = async (
    input: ConfigureInput,
  ): Promise<
    ActionOutcome<{
      readonly activeBot: string;
      readonly scope: DemosScope;
      readonly webEnabled: boolean;
    }>
  > => {
    const auth = requireMember();
    if (!auth.ok) return auth.outcome;

    const targetScope = "self";
    const expectedOwner = auth.me;
    const snap = state.getSnapshot();
    if (input.connectApp) {
      const { job, callId, app, device, apps, approvalScope, roomId } = input.connectApp;
      const targets = apps?.length ? apps : [{ app, device }];
      const request = pendingInputs(snap.active);
      if (
        !request ||
        request.job !== job ||
        request.callId !== callId ||
        !targets.every((entry) => request.apps.includes(entry.app)) ||
        snap.active?.bot !== snap.activeBot.id ||
        snap.active.owner !== auth.me ||
        snap.busy ||
        auth.closed
      )
        return changedTask();
      const checks = targets.map((entry) => ({ ...entry, access: appAccess(snap, entry.app) }));
      if (checks.some(({ device: dev, access }) => !access.available || access.device !== dev || access.connected)) {
        return changedGrants();
      }
      const revision = revisionId;
      const bot = snap.activeBot;
      const grantBotApps = [...new Set(checks.filter((c) => c.access.grantBot).map((c) => c.app))];
      if (grantBotApps.length > 0) {
        if (bot.plugins.length + grantBotApps.length > 32) return changedGrants();
        const saved = await saveBot({ id: bot.id, name: bot.name, plugins: [...bot.plugins, ...grantBotApps] });
        if (!saved.ok) return saved;
      }
      if (approvalScope === "assistant" || approvalScope === "room") {
        attemptedAutoClears.add(JSON.stringify([revisionId, job, callId, "app"]));
        const resolvedRoom = approvalScope === "room" ? resolveTaskRoomId(snap.active, roomId) : undefined;
        if (approvalScope === "assistant" || resolvedRoom) {
          const now = ctx.clock.now();
          await persistApprovalGrants(
            auth.cityDid,
            auth.me,
            targets.map(({ app: targetApp }) => {
              const fp = appApprovalFingerprint(targetApp);
              return {
                id: hashCommandInput({
                  kind: "app",
                  target: targetApp,
                  fingerprint: fp,
                  scope: approvalScope,
                  botId: bot.id,
                  roomId: resolvedRoom ?? "",
                }),
                kind: "app" as const,
                target: targetApp,
                fingerprint: fp,
                scope: approvalScope,
                botId: bot.id,
                ...(resolvedRoom ? { roomId: resolvedRoom } : {}),
                createdAt: now,
              };
            }),
          );
        }
      }
      const deviceApps = new Set(checks.filter((c) => c.device).map((c) => c.app));
      if (deviceApps.size > 0) {
        const latest = state.getSnapshot();
        if (
          disposed ||
          revisionId !== revision ||
          latest.activeBot.id !== bot.id ||
          latest.active?.job !== job ||
          latest.active.pending?.callId !== callId ||
          latest.cityClosed
        )
          return changedTask();
        return configure({ disabledPlugins: latest.disabledPlugins.filter((id) => !deviceApps.has(id)) });
      }
      return { ok: true, data: { activeBot: bot.id, scope: targetScope, webEnabled: snap.webEnabled } };
    }
    let nextBot: DemosBot | undefined;
    let nextActiveJobId: string | undefined;
    let shouldClearActive = input.clearActive === true;

    if (input.bot !== undefined && input.bot.trim() !== "") {
      const requested = input.bot.trim();
      nextBot = snap.bots.find((b) => b.id === requested);
      if (!nextBot) {
        return {
          ok: false,
          error: {
            code: "not_found",
            field: "bot",
            retryable: false,
            messageKey: "No Agent matches that identifier.",
          },
        };
      }
      if (!shouldClearActive) {
        const latestForBot = snap.tasks.find((t) => t.bot === nextBot?.id && t.scope === targetScope);
        const knownForBot = latestForBot?.job ?? findKnownBotJob(expectedOwner, nextBot.id);
        if (knownForBot) nextActiveJobId = knownForBot;
        else shouldClearActive = true;
      }
    }

    if (input.mainBot !== undefined || input.botGroup) {
      const { mainBot, botGroup } = input;
      const revision = revisionId;
      const save = async (): Promise<ActionOutcome<never> | undefined> => {
        const current = state.getSnapshot();
        if (disposed || revisionId !== revision || !(current.canManageCity || current.canUseAssistant) || current.cityClosed)
          return coordinatorForbiddenOutcome();
        if ([mainBot, botGroup?.bot].some((id) => id !== undefined && !current.bots.some((bot) => bot.id === id)))
          return { ok: false, error: { code: "not_found", retryable: false, messageKey: "No Agent matches that identifier." } };
        const { roster, activeBotId } = localState.getSnapshot();
        const groups = { ...roster.groups };
        if (botGroup) {
          const name = botGroup.name.trim();
          if (name) groups[botGroup.bot] = name;
          else delete groups[botGroup.bot];
        }
        const next = { main: mainBot ?? roster.main, groups };
        try {
          await rosterSync.saveSelection(auth, next);
        } catch {
          return { ok: false, error: { code: "external_failed", retryable: true, messageKey: "Couldn’t save Agent settings. Try again." } };
        }
        if (disposed || revisionId !== revision) return coordinatorForbiddenOutcome();
        updateLocal({
          roster: next,
          ...(mainBot && !activeBotId && !localState.getSnapshot().activeBotId ? { activeBotId: current.activeBot.id } : {}),
        });
      };
      const failure = await rosterSync.serial(save);
      if (failure) return failure;
      void rosterSync.sync(auth);
    }
    if (input.eventReminders) {
      const { city, me, focus, topic } = input.eventReminders;
      const save = async (): Promise<ActionOutcome<never> | undefined> => {
        const current = requireCoordinator();
        if (disposed || !current.ok || current.closed || current.me !== me || current.cityDid !== city)
          return coordinatorForbiddenOutcome();
        const key = reminderKey(city, me);
        const choice = { focus, topic };
        try {
          await ctx.data.write(CONNECTORS_STORE_TYPE, key, choice);
        } catch {
          return { ok: false, error: { code: "external_failed", retryable: true, messageKey: "Couldn’t save Agent settings. Try again." } };
        }
        if (!disposed) updateLocal({ reminders: new Map(localState.getSnapshot().reminders).set(key, choice) });
      };
      const pending = reminderWrites.then(save, save);
      reminderWrites = pending;
      const failure = await pending;
      if (failure) return failure;
    }
    if (input.libraryStar) {
      const { bot, id, starred } = input.libraryStar;
      const writeStar = async (): Promise<ActionOutcome<never> | undefined> => {
        const latest = state.getSnapshot();
        if (disposed || !latest.me || latest.me !== auth.me || latest.city !== auth.cityDid) return signInRequiredOutcome();
        const available = new Set(libraryItems(latest.libraryTasks, bot).map((item) => item.id));
        if (bot !== latest.activeBot.id || !available.has(id)) {
          return { ok: false, error: { code: "not_found", retryable: false, messageKey: "This item is no longer in the Library." } };
        }
        const key = libraryKey(auth.cityDid, auth.me, bot);
        const items = new Set(latest.starredItems);
        if (items.has(id) === starred) return;
        if (starred) items.add(id);
        else items.delete(id);
        if (items.size > MAX_LIBRARY_STARS) {
          for (const item of items) if (!available.has(item)) items.delete(item);
          if (items.size > MAX_LIBRARY_STARS) {
            return { ok: false, error: { code: "invalid", retryable: false, messageKey: "You’ve reached the star limit." } };
          }
        }
        try {
          await ctx.data.write(CONNECTORS_STORE_TYPE, key, { items: [...items] });
        } catch {
          return { ok: false, error: { code: "external_failed", retryable: true, messageKey: "Couldn’t save the star." } };
        }
        if (!disposed) updateLocal({ stars: new Map(localState.getSnapshot().stars).set(key, [...items]) });
      };
      const pending = starWrites.then(writeStar, writeStar);
      starWrites = pending;
      const failure = await pending;
      if (failure) return failure;
    }
    const curPrefs = localState.getSnapshot();
    const nextDisabledPlugins = input.disabledPlugins !== undefined ? cleanPluginsList(input.disabledPlugins) : undefined;
    if (
      nextDisabledPlugins?.some((p) => (p === "post" || p === "archive") && !snap.disabledPlugins.includes(p)) &&
      (await draftsActive(auth.me))
    ) {
      return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Pause automatic drafts first." } };
    }
    if (disposed || state.getSnapshot().me !== auth.me || state.getSnapshot().city !== auth.cityDid) return coordinatorForbiddenOutcome();
    const nextPinnedBots = input.pinnedBots !== undefined ? cleanBotIdList(input.pinnedBots) : undefined;
    const nextBotOrder = input.botOrder !== undefined ? cleanBotIdList(input.botOrder) : undefined;
    const nextHiddenBots =
      input.hiddenBots !== undefined
        ? cleanBotIdList(input.hiddenBots)
        : nextBot && curPrefs.hiddenBots.includes(nextBot.id)
          ? curPrefs.hiddenBots.filter((id) => id !== nextBot.id)
          : undefined;
    const nextUnreadBots =
      input.unreadBots !== undefined
        ? cleanBotIdList(input.unreadBots)
        : nextBot && curPrefs.unreadBots.includes(nextBot.id)
          ? curPrefs.unreadBots.filter((id) => id !== nextBot.id)
          : undefined;

    const willLoadSelectedBot = Boolean(
      nextBot &&
        ctx["svc.demos"] !== undefined &&
        !input.clearActive &&
        !(nextActiveJobId !== undefined && isTaskHydrated(curPrefs.byJob.get(nextActiveJobId))),
    );
    const botClaim = willLoadSelectedBot && nextBot ? claimLoading(loadingBotTokens, nextBot.id, "loadingBots", false) : undefined;
    const jobClaim =
      willLoadSelectedBot && nextActiveJobId !== undefined
        ? claimLoading(loadingJobTokens, nextActiveJobId, "loadingJobs", false)
        : undefined;
    let transferredLoading = false;
    try {
      updateLocal({
        ...(input.webEnabled !== undefined ? { webEnabled: input.webEnabled } : {}),
        ...(nextDisabledPlugins !== undefined ? { disabledPlugins: nextDisabledPlugins } : {}),
        ...(nextPinnedBots !== undefined ? { pinnedBots: nextPinnedBots } : {}),
        ...(nextHiddenBots !== undefined ? { hiddenBots: nextHiddenBots } : {}),
        ...(nextUnreadBots !== undefined ? { unreadBots: nextUnreadBots } : {}),
        ...(nextBotOrder !== undefined ? { botOrder: nextBotOrder } : {}),
        ...(input.scope !== undefined ? { scope: targetScope } : {}),
        ...(nextBot ? { activeBotId: nextBot.id, scope: targetScope } : {}),
        ...(nextActiveJobId !== undefined ? { activeJobId: nextActiveJobId, clearError: true } : {}),
        ...(shouldClearActive ? { clearActiveJob: true, clearError: true } : {}),
        ...(botClaim?.nextSet ? { loadingBots: botClaim.nextSet } : {}),
        ...(jobClaim?.nextSet ? { loadingJobs: jobClaim.nextSet } : {}),
      });

      if (nextBot) writeLastActiveBot(auth.cityDid, auth.me, nextBot.id);
      const revision = selectionRevision;
      if (
        input.webEnabled !== undefined ||
        nextDisabledPlugins !== undefined ||
        nextPinnedBots !== undefined ||
        nextHiddenBots !== undefined ||
        nextUnreadBots !== undefined ||
        nextBotOrder !== undefined
      ) {
        const latestPrefs = localState.getSnapshot();
        await ctx.data
          .write(CONNECTORS_STORE_TYPE, prefsKey(auth.cityDid, auth.me), {
            webEnabled: latestPrefs.webEnabled,
            disabledPlugins: [...latestPrefs.disabledPlugins],
            pinnedBots: [...latestPrefs.pinnedBots],
            hiddenBots: [...latestPrefs.hiddenBots],
            unreadBots: [...latestPrefs.unreadBots],
            botOrder: [...latestPrefs.botOrder],
          })
          .catch(() => {});
      }

      const agent = ctx["svc.demos"];
      if (nextBot && agent !== undefined && selectionRevision === revision) {
        const botId = nextBot.id;
        const current = (): boolean => {
          if (disposed || revision !== selectionRevision) return false;
          const latest = state.getSnapshot();
          return latest.me === auth.me && latest.city === auth.cityDid && latest.scope === targetScope && latest.activeBot.id === botId;
        };
        const cur = localState.getSnapshot();
        const statusKey = memoryScope(expectedOwner, botId);
        const prevStatus = cur.botStatuses.get(statusKey);
        if (prevStatus && prevStatus.unread > 0) {
          const nextStatuses = new Map(cur.botStatuses);
          nextStatuses.set(statusKey, { ...prevStatus, unread: 0 });
          updateLocal({ botStatuses: nextStatuses });
        }
        void syncBotExtras(botId, current);
        const cached = nextActiveJobId === undefined ? undefined : cur.byJob.get(nextActiveJobId);
        const alreadyHydrated = isTaskHydrated(cached);

        const loadAndSelectJob = async (jobId: string): Promise<void> => {
          const opened = await refreshTask(agent, jobId, current);
          if (current() && opened?.bot === botId && opened.owner === expectedOwner && inChat(opened) !== false) {
            updateLocal({ activeJobId: opened.job });
          }
        };

        const syncHomeJob = async (): Promise<void> => {
          const remoteHomeJob = await syncBotHome(botId, true, current);
          if (!current() || input.clearActive || !remoteHomeJob || localState.getSnapshot().deletedJobs.has(remoteHomeJob)) return;
          if (nextActiveJobId === remoteHomeJob) {
            const local = localState.getSnapshot();
            const status = local.botStatuses.get(statusKey);
            const task = local.byJob.get(remoteHomeJob);
            if (
              !isTaskHydrated(task) ||
              (status?.job === remoteHomeJob &&
                task &&
                (status.state === "waiting_approval" ||
                  (status.state && status.state !== task.state) ||
                  status.updatedAt > Math.max(task.updatedAt, task.entries?.at(-1)?.at ?? task.events.at(-1)?.at ?? 0)))
            ) {
              await loadAndSelectJob(remoteHomeJob);
            }
            return;
          }
          if (nextActiveJobId && state.getSnapshot().botStatuses[botId]?.job !== remoteHomeJob) return;
          await loadAndSelectJob(remoteHomeJob);
        };

        if (nextActiveJobId !== undefined && !alreadyHydrated && !input.clearActive) {
          const knownJobId = nextActiveJobId;
          transferredLoading = true;
          const knownWork = loadAndSelectJob(knownJobId).finally(() => {
            jobClaim?.release();
          });
          const homeWork = syncHomeJob();
          void Promise.allSettled([knownWork, homeWork]).finally(() => {
            botClaim?.release();
          });
        } else if (nextActiveJobId !== undefined && alreadyHydrated && cached) {
          if (needsWatch(cached)) {
            if (!subscriptions.has(cached.job)) void followJob(cached.job);
          } else if (needsRemoteHydration(cached)) {
            void refreshTask(agent, cached.job, current);
          }
          void syncHomeJob();
        } else if (!input.clearActive) {
          transferredLoading = true;
          void syncHomeJob().finally(() => {
            jobClaim?.release();
            botClaim?.release();
          });
        } else {
          void syncBotHome(botId, true, current);
        }
      }
    } finally {
      if (!transferredLoading) {
        jobClaim?.release();
        botClaim?.release();
      }
    }
    if (input.bot !== undefined || input.disabledPlugins !== undefined || input.refresh === true) retryPendingWork();
    if (input.refresh === true) {
      subscriptions.wake();
      await refresh();
    }

    const updated = state.getSnapshot();
    return {
      ok: true,
      data: {
        activeBot: updated.activeBot.id,
        scope: updated.scope,
        webEnabled: updated.webEnabled,
      },
    };
  };

  let wakeFlight: Promise<void> | undefined;
  let wakeQueued = false;

  const wake = (): void => {
    const cur = localState.getSnapshot();
    if (disposed || !cur.hydrated) return;
    const auth = requireMember();
    if (!auth.ok || !ctx["svc.demos"] || agentClient.status().readiness === "offline") return;
    subscriptions.wake();
    resumeCachedRunningWatches();
    retryPendingWork();
    const outboxPrefix = `${auth.cityDid}:${auth.me}:`;
    const hasPendingOutbox = outbox.source
      .getSnapshot()
      .some(
        (entry) =>
          entry.scope.startsWith(outboxPrefix) &&
          (entry.delivery === "unsent" || entry.delivery === "sending" || entry.delivery === "unknown"),
      );
    const now = ctx.clock.now();
    if (
      state.getSnapshot().connection === "ready" &&
      localState.getSnapshot().initialHistorySettled &&
      !hasPendingOutbox &&
      !pendingWorkFailed &&
      lastCompletedSyncAt > 0 &&
      now > lastCompletedSyncAt &&
      now - lastCompletedSyncAt < WAKE_SYNC_THROTTLE_MS
    ) {
      return;
    }
    if (wakeFlight) {
      wakeQueued = true;
      return;
    }
    const run = async (): Promise<void> => {
      do {
        wakeQueued = false;
        const auth = requireMember();
        const agent = ctx["svc.demos"];
        if (!agent || !auth.ok || agentClient.status().readiness === "offline") return;
        const keyState = localState.getSnapshot().agentKeyState;
        if (keyState === "offline" || keyState === "unknown") {
          await refresh();
        } else {
          await syncTasks(agent, auth.me, auth.cityDid, agentCheck, true);
        }
      } while (wakeQueued && !disposed);
    };
    wakeFlight = run().finally(() => {
      wakeFlight = undefined;
    });
  };

  ctx.effect(() => {
    let sessionKey: string | undefined;
    let lastCityDid: string | undefined;
    let lastConnectedAgent: unknown;
    const connect = (serviceChanged = false) => {
      if (disposed || !localState.getSnapshot().hydrated) return;
      const auth = requireMember();
      const nextCity = auth.ok ? auth.cityDid : undefined;
      if (lastCityDid !== undefined && lastCityDid !== nextCity) {
        invalidatePluginSchemaCache(ctx.commandBus);
      }
      lastCityDid = nextCity;
      const next = auth.ok ? JSON.stringify([auth.me, auth.cityDid, auth.canManageCity, auth.canUseAssistant]) : undefined;
      if (!serviceChanged && sessionKey === next) return;
      sessionKey = next;
      lastConnectedAgent = ctx["svc.demos"];
      agentCheck += 1;
      if (serviceChanged) subscriptions.wake(true);
      if (!auth.ok || !ctx["svc.demos"]) {
        updateLocal({ agentKeyState: "unknown", supportsShortTexts: false, syncingHistory: false, stateCheckInFlight: false });
        return;
      }
      if (agentClient.status().readiness === "offline") {
        updateLocal({
          ...(localState.getSnapshot().agentKeyState !== "ready" ? { agentKeyState: "offline" } : {}),
          syncingHistory: false,
          stateCheckInFlight: false,
        });
        return;
      }
      const curLocal = localState.getSnapshot();
      const shouldResetSettled =
        !curLocal.initialHistorySettled || (curLocal.agentKeyState === "unknown" && curLocal.byJob.size === 0 && lastCompletedSyncAt === 0);
      updateLocal({
        ...(curLocal.agentKeyState !== "ready" ? { agentKeyState: "checking" } : {}),
        supportsShortTexts: false,
        ...(shouldResetSettled ? { initialHistorySettled: false } : {}),
        syncingHistory: true,
        stateCheckInFlight: true,
      });
      resumeCachedRunningWatches();
      retryPendingWork();
      void refresh();
    };
    const activate = () => {
      void ensureReady().then(() => {
        if (disposed || !requireMember().ok) return;
        void listPlugins();
        connect();
      });
    };
    let probedScope: string | undefined;
    let probedWhenLoaded = false;
    const isDefinitePersonalDenial = (err: unknown): boolean => {
      if (!err || typeof err !== "object") return false;
      const rec = err as { word?: unknown; status?: unknown; code?: unknown };
      return rec.word === "deny" || rec.status === 403 || rec.code === "forbidden";
    };
    const probePersonalAccess = () => {
      const view = ctx.city.source.getSnapshot();
      const me = view.me ?? "";
      const cityDid = view.did;
      const agent = ctx["svc.demos"];
      if (!me || !cityDid || view.holders.coordinator.includes(me) || !agent) return;
      const scope = personalBotScopeKey(cityDid, me);
      if (probedScope === scope && (probedWhenLoaded || !view.loaded)) return;
      probedScope = scope;
      const loadedAtStart = view.loaded;
      probedWhenLoaded = loadedAtStart;
      void agent.call("settings-get", {}).then(
        (res) => {
          if (disposed || probedScope !== scope) return;
          const allowed = isPlainRecord(res) && typeof res.key === "string";
          if (allowed && typeof res.rosterRevision === "string" && typeof res.rosterState === "string") {
            probedRosterReply = { scope, revision: res.rosterRevision, state: res.rosterState };
          }
          updateLocal({ personalAccess: { scope, allowed } });
          agentClient.status();
          if (allowed) activate();
        },
        (err) => {
          if (disposed || probedScope !== scope) return;
          const readiness = agentClient.status().readiness;
          if (!isDefinitePersonalDenial(err) && readiness !== "ready") {
            probedScope = undefined;
            probedWhenLoaded = false;
            return;
          }
          if (!loadedAtStart) {
            probedWhenLoaded = false;
          }
          updateLocal({ personalAccess: { scope, allowed: false } });
        },
      );
    };
    const stopCity = ctx.city.source.subscribe(() => {
      probePersonalAccess();
      const auth = requireMember();
      if (identity === (auth.ok ? personalBotScopeKey(auth.cityDid, auth.me) : undefined)) return;
      sessionKey = undefined;
      invalidatePluginSchemaCache(ctx.commandBus);
      if (!ctx.city.source.getSnapshot().loaded) void ctx.city.refresh?.().catch(() => undefined);
      activate();
    });
    const stopServices = ctx.on?.("services/changed", (name) => {
      if (name === "demos" || name === "agent") {
        probedScope = undefined;
        probedWhenLoaded = false;
        probedRosterReply = undefined;
        probePersonalAccess();
        connect(true);
      }
    });
    let prevAgentReadiness = agentClient.status().readiness;
    const stopAgentClient =
      ctx["domain.services"] !== undefined
        ? agentClient.source.subscribe(() => {
            const nextReadiness = agentClient.status().readiness;
            const wasReady = prevAgentReadiness === "ready";
            prevAgentReadiness = nextReadiness;
            if (!wasReady && nextReadiness === "ready") {
              if (!localState.getSnapshot().personalAccess?.allowed) {
                probedScope = undefined;
                probedWhenLoaded = false;
                probePersonalAccess();
              }
              const keyState = localState.getSnapshot().agentKeyState;
              if (keyState === "ready" || keyState === "setup") wake();
              else if (ctx["svc.demos"] !== lastConnectedAgent || keyState === "offline" || keyState === "unknown") connect(true);
            }
          })
        : undefined;
    if (!ctx.city.source.getSnapshot().loaded) void ctx.city.refresh?.().catch(() => undefined);
    probePersonalAccess();
    activate();
    return () => {
      disposed = true;
      cardQueue.clear();
      rosterSync.reset();
      subscriptions.cancelAll();
      turnStore.clear();
      inFlightAfterEntryId.clear();
      staleApprovalSync.clear();
      pluginsLoadedRevision = -1;
      pluginsInFlight = undefined;
      pendingTurns.clear();
      inMemoryWirePayloads.clear();
      inFlightRefreshes.clear();
      loadingBotTokens.clear();
      loadingJobTokens.clear();
      clearPrefetchState();
      probedRosterReply = undefined;
      stopAgentClient?.();
      stopServices?.();
      stopCity();
      agentClient.dispose();
      workflowClient.dispose();
    };
  }, "demos.lifecycle");

  const commands = demosCommands(
    {
      ensureReady,
      work: createWork(
        ctx,
        agentClient,
        workflowClient,
        outbox,
        () => state.getSnapshot(),
        ensureReady,
        () => (disposed ? -1 : revisionId),
      ),
      ...gardenActions(
        ctx,
        () => state.getSnapshot(),
        (job) => (disposed ? undefined : resolveTargetTask(job)),
      ),
      snapshot: () => state.getSnapshot(),
      search(query, bot) {
        return searchMessages(state.getSnapshot(), allTasks(), query, bot);
      },
      listPlugins,
      saveBot,
      configure,
      open,
      dispatch,
      answer,
      resume,
      steer,
      checkpoints,
      restore,
      branchCheckpoint,
      async syncMemories(bot) {
        await raceClockPause(syncMemories(bot), ctx.clock.pause);
      },
      saveMemory,
      deleteMemory,
      saveRoutine,
      deleteRoutine,
      runRoutine,
      async syncImChannels(filter) {
        await raceClockPause(syncImChannels(filter), ctx.clock.pause);
      },
      guideChannel,
      confirmChannel,
      connectChannel,
      toggleChannel,
      disconnectChannel,
      runAction,
      async archiveRecap(input) {
        if (!resolveTargetTask(input.job)) await open(input.job, input.deliverableId);
        return archiveVerifiedRecap({
          ctx,
          input,
          snapshot: () => state.getSnapshot(),
          task: () => (disposed ? undefined : resolveTargetTask(input.job)),
          onLocalReceipt: recordLocalReceiptInState,
        });
      },
      adopt,
      stop,
      remove,
    },
    () => ctx.clock.now(),
  );

  const dismissSubmission = async (requestId: string): Promise<ActionOutcome<{ readonly dismissed: boolean }>> => {
    const trimmedId = requestId.trim();
    if (!trimmedId) return { ok: true, data: { dismissed: false } };
    const auth = requireMember();
    if (!auth.ok) return auth.outcome;
    const snap = state.getSnapshot();
    await outbox.loadScope(formatOutboxScope(auth.cityDid, auth.me, `bot:${snap.activeBot.id}`));
    if (snap.activeBot.id === "demos") {
      await outbox.loadScope(formatOutboxScope(auth.cityDid, auth.me, "bot:pol"));
    }
    if (snap.active) {
      await outbox.loadScope(formatOutboxScope(auth.cityDid, auth.me, `job:${snap.active.job}`));
    }
    const prefix = `${auth.cityDid}:${auth.me}:`;
    const entry = outbox.source.getSnapshot().find((e) => e.requestId === trimmedId && e.scope.startsWith(prefix));
    if (!entry) return { ok: true, data: { dismissed: false } };
    clearPendingTracking(entry.scope, entry.requestId);
    const dismissed = await outbox.dismiss(entry.scope, entry.requestId);
    return { ok: true, data: { dismissed } };
  };

  const retrySubmission = async (
    requestId: string,
    uiLang?: string,
  ): Promise<ActionOutcome<{ readonly requestId: string; readonly job: string; readonly state: string }>> => {
    const trimmedId = requestId.trim();
    if (!trimmedId) {
      return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Enter a task instruction." } };
    }
    const auth = requireMember();
    if (!auth.ok) return auth.outcome;
    const snap = state.getSnapshot();
    await outbox.loadScope(formatOutboxScope(auth.cityDid, auth.me, `bot:${snap.activeBot.id}`));
    if (snap.activeBot.id === "demos") {
      await outbox.loadScope(formatOutboxScope(auth.cityDid, auth.me, "bot:pol"));
    }
    if (snap.active) {
      await outbox.loadScope(formatOutboxScope(auth.cityDid, auth.me, `job:${snap.active.job}`));
    }
    const prefix = `${auth.cityDid}:${auth.me}:`;
    const entry = outbox.source.getSnapshot().find((e) => e.requestId === trimmedId && e.scope.startsWith(prefix));
    if (!entry || (entry.operation !== "demos.send" && entry.operation !== "agent.start" && entry.operation !== "agent.say")) {
      return { ok: false, error: { code: "not_found", retryable: false, messageKey: "No task matches that job identifier." } };
    }
    if (entry.delivery === "accepted") {
      clearPendingTracking(entry.scope, entry.requestId);
      const job =
        typeof entry.receipt?.threadId === "string"
          ? entry.receipt.threadId
          : typeof entry.receipt?.job === "string"
            ? entry.receipt.job
            : typeof entry.meta.job === "string"
              ? entry.meta.job
              : entry.requestId;
      const stateName =
        typeof entry.receipt?.state === "string"
          ? mapThreadState(entry.receipt.state)
          : (localState.getSnapshot().byJob.get(job)?.state ?? "done");
      return { ok: true, data: { requestId: entry.requestId, job, state: stateName } };
    }
    const isStart = entry.operation === "agent.start" || (entry.operation === "demos.send" && !entry.scope.includes(":job:"));
    const preflightFailure = preflightAgentOutcome(isStart);
    if (preflightFailure) return preflightFailure;
    const agent = ctx["svc.demos"];
    if (!agent) return preflightFailure!;

    let storedWire: Record<string, unknown> | undefined = inMemoryWirePayloads.get(`${entry.scope}\0${entry.requestId}`);
    if (!storedWire && typeof entry.meta.wireJson === "string") {
      try {
        const parsed: unknown = JSON.parse(entry.meta.wireJson);
        if (isPlainRecord(parsed)) storedWire = parsed;
      } catch {}
    }

    const check = agentCheck;
    const selection = selectionRevision;
    const sentAt = performance.now();
    const rawEntryBot = typeof entry.meta.bot === "string" ? entry.meta.bot : snap.activeBot.id;
    const botId = rawEntryBot === "pol" ? "demos" : rawEntryBot;
    if (storedWire?.bot === "pol") {
      storedWire = { ...storedWire, bot: "demos" };
    }
    updateLocal({ busy: true, clearError: true });

    try {
      assertServicePreflight(ctx, agentClient, "threads-send");

      const threadIdFromStore =
        typeof storedWire?.threadId === "string"
          ? storedWire.threadId
          : typeof storedWire?.job === "string"
            ? storedWire.job
            : typeof entry.meta.job === "string"
              ? entry.meta.job
              : undefined;
      const sendText =
        typeof storedWire?.text === "string"
          ? storedWire.text
          : typeof storedWire?.ask === "string"
            ? storedWire.ask
            : typeof entry.meta.text === "string"
              ? entry.meta.text
              : "";
      const sendThread = (id: string) => {
        const wire: Record<string, unknown> = {
          requestId: id,
          ...(threadIdFromStore ? { threadId: threadIdFromStore } : {}),
          owner: typeof storedWire?.owner === "string" ? storedWire.owner : auth.me,
          bot: botId,
          text: sendText,
          soul:
            typeof storedWire?.soul === "string"
              ? storedWire.soul
              : (state
                  .getSnapshot()
                  .bots.find((b) => b.id === botId)
                  ?.prompt.trim() ?? ""),
          ...(Array.isArray(storedWire?.artifactIds) ? { artifactIds: storedWire.artifactIds } : {}),
          ...(Array.isArray(storedWire?.inlineAttachments) ? { inlineAttachments: storedWire.inlineAttachments } : {}),
          ...(typeof storedWire?.cardFeedback === "string" ? { cardFeedback: storedWire.cardFeedback } : {}),
          ...(storedWire?.replyMode === "messages" || entry.meta.replyMode === "messages" ? { replyMode: "messages" as const } : {}),
          ...(uiLang ? { uiLang } : {}),
        };
        return agent.call("threads-send", wire as Args<typeof demosDescription, "threads-send">);
      };
      type SendReply = Awaited<ReturnType<typeof sendThread>>;
      const retried = await outbox.retry<SendReply>(entry.scope, entry.requestId, {
        lookupReceipt: (e) =>
          (isStart && !threadIdFromStore
            ? lookupThreadSendReceipt({
                agent,
                entry: e,
                owner: auth.me,
                onSnapshot: async (id, remoteSnap, replaceEntries) => {
                  await applyRemoteSnapshot(id, remoteSnap, replaceEntries);
                },
              })
            : lookupAgentJobMutationReceipt({
                agent,
                entry: e,
                onSnapshot: async (id, remoteSnap, replaceEntries) => {
                  await applyRemoteSnapshot(id, remoteSnap, replaceEntries);
                },
              })) as Promise<import("@pol/app-kit").OutboxReceiptLookupResult<SendReply>>,
        resend: sendThread,
        initialExecution: "running",
      });
      if (retried.status !== "accepted") {
        if (retried.error !== undefined && isDefiniteHostRefusal(retried.error)) {
          clearPendingTracking(entry.scope, entry.requestId);
          await outbox.dismiss(entry.scope, entry.requestId);
        }
        throw retried.error ?? new Error("Couldn’t send message. Try again.");
      }
      clearPendingTracking(entry.scope, entry.requestId);
      const res = retried.value ?? (retried.receipt as SendReply | undefined);
      if (!res) throw new Error("Couldn’t send message. Try again.");
      if (disposed || identity !== personalBotScopeKey(auth.cityDid, auth.me)) {
        throw new Error("This conversation is unavailable.");
      }
      const job = res.threadId;
      const mappedState = mapThreadState(res.state);
      await outbox.updateExecution(entry.scope, entry.requestId, executionForJobState(mappedState));

      if (isStart) {
        const activate = () => selectionRevision === selection && state.getSnapshot().activeBot.id === botId;
        const existing = localState.getSnapshot().byJob.get(job);
        const now = ctx.clock.now();
        rememberTurn(job, sentAt, entryCursor(existing));
        if (mappedState === "done") {
          await openTask(job, activate());
        } else {
          await upsertTask(
            existing
              ? accepted(existing, mappedState)
              : {
                  job,
                  bot: botId,
                  owner: auth.me,
                  scope: "self",
                  role: "general",
                  state: mappedState,
                  ask: sendText,
                  steps: 0,
                  tokens: 0,
                  plan: [],
                  checkpoints: [],
                  deliverables: [],
                  events: [],
                  createdAt: now,
                  updatedAt: now,
                },
          );
          updateLocal({
            ...(check === agentCheck && localState.getSnapshot().agentKeyState === "offline" ? { agentKeyState: "ready" } : {}),
            ...(activate() ? { activeJobId: job, activeBotId: botId } : {}),
          });
          void followJob(job, { queued: mappedState === "queued" });
        }
        return { ok: true, data: { requestId: entry.requestId, job, state: mappedState } };
      }

      const target = resolveTargetTask(job);
      const staleBeforeRetry = findPendingDeviceWorkForSync(target);
      if (!agent.watch && staleBeforeRetry) staleApprovalSync.set(job, staleBeforeRetry);
      if (!retried.recovered) rememberTurn(job, sentAt, target ? entryCursor(target) : 0);
      if (retried.recovered) {
        if (staleBeforeRetry && !needsWatch({ state: mappedState })) void refreshTask(agent, job);
        if (needsWatch({ state: mappedState })) void followJob(job, { queued: mappedState === "queued" });
      } else if (target && job !== target.job) {
        const activate = state.getSnapshot().activeBot.id === target.bot;
        if (!(await openTask(job, activate))) void followJob(job);
      } else {
        if (target && mappedState !== target.state) await upsertTask(accepted(target, mappedState));
        if (mappedState !== "queued" && needsWatch({ state: mappedState })) wakeActiveJob(job);
        else void followJob(job, { queued: mappedState === "queued" });
      }
      return { ok: true, data: { requestId: entry.requestId, job, state: mappedState } };
    } catch (err) {
      const current = check === agentCheck;
      const entryAfter = outbox.getEntry(entry.scope, entry.requestId);
      const uncertain = Boolean(entryAfter && isRetryableOutboxDelivery(entryAfter)) && isLostReceiptError(err);
      const retryDetail =
        isPlainRecord(err) && (err.service === "demos" || err.service === "agent") && typeof err.detail === "string"
          ? err.detail
          : errorMessage(err);
      const retryRefusal = [
        "There are multiple pending approvals for this assistant in this thread. Handle the other pending approvals first, then try again.",
        "An approval signature is currently being processed. Wait for it to finish, then try again.",
        "Pending approval state changed. Try again.",
      ].find((text) => retryDetail.endsWith(text));
      const outcome = serviceActionOutcome(err, {
        dispatched: !isPreWireOfflineError(err),
        uncertain,
        ...(current ? (retryRefusal ? { messageOverride: retryRefusal } : {}) : { messageOverride: "Couldn’t send message. Try again." }),
      });
      if (!disposed && current && !uncertain && state.getSnapshot().activeBot.id === botId) {
        updateLocal({ error: outcome.error.messageKey });
      }
      return outcome;
    } finally {
      if (!disposed) updateLocal({ busy: false });
    }
  };

  const uploadAttachment = async (input: UploadAttachmentInput): Promise<ActionOutcome<UploadAttachmentResult>> => {
    await ensureReady();
    if (containsTelegramToken(input.name)) return blockedToken();
    const auth = requireMember();
    if (!auth.ok) return auth.outcome;
    if (auth.closed) {
      return {
        ok: false,
        error: {
          code: "forbidden",
          retryable: false,
          messageKey: "This city is closed to new records.",
        },
      };
    }
    const preflightFailure = preflightAgentOutcome(true);
    if (preflightFailure) return preflightFailure;
    const agent = ctx["svc.demos"];
    if (!agent) return preflightAgentOutcome(true)!;
    try {
      await assertServicePreflight(ctx, agentClient, "artifacts-upload");
      const res = await agent.call("artifacts-upload", {
        name: input.name,
        mime: input.mime,
        bytes: input.bytes,
        ...(input.bot ? { bot: input.bot } : {}),
        ...(input.threadId ? { threadId: input.threadId } : {}),
        ...(input.clientNonce ? { clientNonce: input.clientNonce } : {}),
        ...(input.uploadId !== undefined ? { uploadId: input.uploadId } : {}),
        ...(input.offset !== undefined ? { offset: input.offset } : {}),
        ...(input.totalSize !== undefined ? { totalSize: input.totalSize } : {}),
        ...(input.done !== undefined ? { done: input.done } : {}),
      });
      return {
        ok: true,
        data: {
          uploadId: String(res.uploadId),
          ...(typeof res.artifactId === "string" && res.artifactId ? { artifactId: res.artifactId } : {}),
          size: Number(res.size),
          mime: String(res.mime),
          ...(typeof res.offset === "number" || typeof res.offset === "bigint" ? { offset: Number(res.offset) } : {}),
          ...(typeof res.complete === "boolean" ? { complete: res.complete } : {}),
        },
      };
    } catch (err) {
      return serviceActionOutcome(err, {
        dispatched: !isPreWireOfflineError(err),
        uncertain: false,
      });
    }
  };

  const prefetchBot = (botId: string): void => {
    const cleanId = botId.trim();
    if (!cleanId || disposed) return;
    const auth = requireMember();
    const agent = ctx["svc.demos"];
    if (!auth.ok || !agent) return;
    const snap = state.getSnapshot();
    if (snap.connection !== "ready" || snap.activeBot.id === cleanId) return;
    const knownJob = findKnownBotJob(auth.me, cleanId);
    if (!knownJob) return;
    const existing = localState.getSnapshot().byJob.get(knownJob);
    if (isTaskHydrated(existing) || subscriptions.has(knownJob) || inFlightRefreshes.has(knownJob) || prefetchedJobs.has(knownJob)) return;
    if (pendingPrefetches.has(cleanId)) return;
    const revision = revisionId;
    const check = agentCheck;
    const generation = prefetchGeneration;
    pendingPrefetches.add(cleanId);
    void (async () => {
      try {
        if (ctx.clock.pause) await ctx.clock.pause(PREFETCH_DEBOUNCE_MS);
        else await Promise.resolve();
      } finally {
        pendingPrefetches.delete(cleanId);
      }
      if (disposed || revision !== revisionId || check !== agentCheck || generation !== prefetchGeneration) return;
      const curAuth = requireMember();
      const curAgent = ctx["svc.demos"];
      if (!curAuth.ok || !curAgent || state.getSnapshot().connection !== "ready") return;
      const jobToFetch = findKnownBotJob(curAuth.me, cleanId);
      if (!jobToFetch) return;
      const curExisting = localState.getSnapshot().byJob.get(jobToFetch);
      if (
        isTaskHydrated(curExisting) ||
        subscriptions.has(jobToFetch) ||
        inFlightRefreshes.has(jobToFetch) ||
        prefetchedJobs.has(jobToFetch)
      )
        return;
      prefetchedJobs.add(jobToFetch);
      void refreshTask(curAgent, jobToFetch);
    })();
  };

  return {
    sources: { state, live: turnStore.liveSource, searchStatus, calendar },
    cards: cardDevice.cards,
    watchAgent: (job, emit) => watchAgentEvents(state, job, emit, cardDevice.watch, turnStore.liveSource),
    wake,
    loadEarlier,
    prefetchBot,
    setInitialBotHint(botId) {
      const clean = botId?.trim();
      initialBotHint = clean || undefined;
    },
    registerTurnCache(cache) {
      turnCache = cache;
      const auth = requireMember();
      if (!disposed && auth.ok && identity === personalBotScopeKey(auth.cityDid, auth.me)) {
        if (localState.getSnapshot().hydrated) {
          void hydrateFromTurnCache(auth.cityDid, auth.me, revisionId);
        } else {
          void startTurnCacheJobsLoad(cache, auth.cityDid, revisionId);
        }
      }
      return () => {
        if (turnCache === cache) turnCache = undefined;
      };
    },
    registerLocalStore(store) {
      localStore = store;
      const auth = requireMember();
      if (!disposed && auth.ok) {
        const cur = localState.getSnapshot();
        const persisted = readDeletedJobs(auth.cityDid, auth.me);
        if (persisted.size > 0) {
          const merged = new Map(persisted);
          for (const [job, at] of cur.deletedJobs) merged.set(job, Math.max(merged.get(job) ?? 0, at));
          const bounded = boundDeletedMap(merged.entries());
          const nextMap = new Map(cur.byJob);
          for (const job of bounded.keys()) nextMap.delete(job);
          updateLocal({
            byJob: nextMap,
            deletedJobs: bounded,
            ...(cur.activeJobId && bounded.has(cur.activeJobId) ? { clearActiveJob: true } : {}),
          });
        }
      }
      return () => {
        if (localStore === store) localStore = undefined;
      };
    },
    readDeck,
    registerSlideRenderer(open) {
      renderer = open;
      return () => {
        if (renderer === open) renderer = undefined;
      };
    },
    retrySubmission,
    dismissSubmission,
    uploadAttachment,
    commands,
  };
}
