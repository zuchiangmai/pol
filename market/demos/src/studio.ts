import { type ActionOutcome, type AppCommandSummary, cell, deriveKept, draftSchedule, hashCommandInput, recapSource } from "@pol/app-kit";
import { sha256, toHex, utf8 } from "@pol/zu";
import { type AdoptResult, adoptDeliverable, LOCAL_RECEIPTS_STORE_TYPE, parseStoredLocalReceipt } from "./adopt.ts";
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
  agentQueueFullMessage,
  collectGrantedPluginSchemasFromBus,
  coordinatorForbiddenOutcome,
  type DemosCtx,
  errorMessage,
  executeGrantedPluginAction,
  fetchMissingDeliverablePluginSummaries,
  invalidatePluginSchemaCache,
  isAgentStateUnconfigured,
  signInRequiredOutcome,
} from "./bus.ts";
import { appAccess, directChat, inChat, pendingInputs, selectedDraft } from "./chat.ts";
import {
  type ConfigureInput,
  type DispatchOptions,
  type DispatchResult,
  demosCommands,
  type EventReminderSettings,
  eventReminderSettings,
  type RunPluginActionInput,
  type RunPluginActionResult,
  type SaveBotInput,
} from "./commands.ts";
import { eventSource } from "./event-calendar.ts";
import { gardenActions, gardenAttachments, gardenBlobs, isGardenSite } from "./garden.ts";
import { createGroups } from "./group-chat.ts";
import { handoffTurns, hasPendingHandoff } from "./handoffs.ts";
import { clearPreviousHistory, currentHistory } from "./history.ts";
import { createLearning } from "./learning.ts";
import type { StudyProject } from "./learning-types.ts";
import { libraryItems, libraryKey, MAX_LIBRARY_STARS } from "./library.ts";
import {
  type AdoptTarget,
  type AgentRoleId,
  archiveDeckCid,
  botPreviewText,
  cloudSetupIssue,
  DEFAULT_PERSONAL_BOTS,
  type DemosAttachment,
  type DemosBot,
  type DemosBotStatus,
  type DemosCheckpoint,
  type DemosDeliverable,
  type DemosDraftRef,
  type DemosEventItem,
  type DemosMemoryItem,
  type DemosModel,
  type DemosReceipt,
  type DemosRoutineItem,
  type DemosScope,
  type DemosSnapshot,
  type DemosTaskDetail,
  deliverableToMarkdown,
  isAgentRole,
  isMissingAiKeyText,
  isPlainRecord,
  RETIRED_PRESET_BOT_IDS,
  resolveBotConnectedPlugins,
  SYSTEM_PLUGIN_APPS,
} from "./model.ts";
import { canContinueProject, projectContext, recentProjectJobs, selectedProject } from "./project-context.ts";
import type { SlideSource } from "./publication.ts";
import { canReceiveInPost, childDrafts, sameArticle, verifiedArticle } from "./recap-delivery.ts";
import { recoveryFor } from "./recovery.ts";
import { mergeListedJobSummary, mergeRemoteTaskSnapshot, type RemoteAgentGetPayload } from "./remote.ts";
import { createRosterSync, personalBotKey, preferredApps } from "./roster-sync.ts";
import { searchMessages } from "./search.ts";
import {
  computeAdaptivePollDelayMs,
  DELETED_TASKS_STORE_TYPE,
  HISTORY_VERSION,
  lastPositiveSeq,
  MAX_CACHED_TASKS_ITEMS,
  MAX_DELETED_TASKS_ITEMS,
  MEMORIES_STORE_TYPE,
  type MemoryCache,
  memoryScope,
  needsRemoteHydration,
  parseCheckpointList,
  parseRoutineItem,
  parseStoredTask,
  ROUTINES_STORE_TYPE,
  raceClockPause,
  readMemories,
  serializeTask,
  TASKS_STORE_TYPE,
  toSummary,
} from "./storage.ts";
import { parseEventJson } from "./turns.ts";
import { openTaskWatch, randomFraction, type TaskWatchHandle } from "./watch.ts";

export type { DemosCtx };

const NON_WEB_USES = ["records", "blobs", "vision", "art"] as const;
const WITH_WEB_USES = ["records", "blobs", "vision", "web", "art"] as const;
const CONNECTORS_STORE_TYPE = "demos/connectors";
const MAX_PENDING_STARTS_ITEMS = 128;
const DEVICE_BOTS = "demos/bots";

function prefsKey(cityDid: string, me: string): string {
  return `prefs.${hashCommandInput({ cityDid, me })}`;
}

function subscribeHostEvent(ctx: object, event: string, listener: (value: unknown) => void): (() => void) | undefined {
  try {
    const on: unknown = Reflect.get(ctx, "on", ctx);
    if (typeof on !== "function") return undefined;
    const stop: unknown = Reflect.apply(on, ctx, [event, listener]);
    return typeof stop === "function" ? () => void Reflect.apply(stop, undefined, []) : undefined;
  } catch {
    return undefined;
  }
}

function botRemovalKey(cityDid: string, me: string, bot: string): string {
  return `personal-removed.${hashCommandInput({ cityDid, me, bot })}`;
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

const HISTORY_CONCURRENCY = 4;

interface LocalDemosState {
  readonly syncingHistory: boolean;
  readonly searchRevision: number;
  readonly hydrated: boolean;
  readonly connection: DemosSnapshot["connection"];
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
  readonly personalBots: ReadonlyMap<string, ReadonlyMap<string, DemosPersonalBotRecord>>;
  readonly localReceipts: ReadonlyMap<string, DemosReceipt>;
  readonly botStatuses: ReadonlyMap<string, DemosBotStatus>;
  readonly memories: MemoryCache;
  readonly routines: ReadonlyMap<string, DemosRoutineItem>;
  readonly plugins: readonly AppCommandSummary[];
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
  id: "pol",
  name: "Pol",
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
  routines: [],
  plugins: [],
  disabledPlugins: [],
  pinnedBots: ["pol"],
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
    syncingHistory: Boolean(ctx["svc.agent"]),
    searchRevision: 0,
    connection: ctx["svc.agent"] ? "checking" : "absent",
    busy: false,
    webEnabled: true,
    disabledPlugins: [],
    pinnedBots: ["pol"],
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
    personalBots: new Map(),
    localReceipts: new Map(),
    botStatuses: new Map(),
    memories: new Map(),
    routines: new Map(),
    plugins: [],
  });

  const localState = cell(initialLocal());
  let identity: string | undefined;
  let revisionId = 0;
  let disposed = false;
  let selectionRevision = 0;
  let agentCheck = 0;
  let starWrites: Promise<unknown> = Promise.resolve();
  let reminderWrites: Promise<unknown> = Promise.resolve();
  const pendingTurns = new Map<string, { sent: number; acceptedMs: number; after: number; seq?: number }>();
  const rememberTurn = (job: string, sent: number, after: number) => {
    pendingTurns.set(job, { sent, after, acceptedMs: Math.round(performance.now() - sent) });
    if (pendingTurns.size > MAX_CACHED_TASKS_ITEMS) pendingTurns.delete(pendingTurns.keys().next().value ?? "");
  };
  const pollGenByJob = new Map<string, number>();
  const activeWatchers = new Map<string, TaskWatchHandle>();
  const pendingStarts = new Map<string, string>();
  const jobGrants = new Map<string, { readonly plugins?: readonly string[]; readonly projectId?: string }>();
  const changedTask = (): ActionOutcome<never> => ({
    ok: false,
    error: { code: "invalid", retryable: false, messageKey: "This task has changed. Open it again." },
  });
  const changedGrants = (): ActionOutcome<never> => ({
    ok: false,
    error: { code: "forbidden", retryable: true, messageKey: "Connected apps changed. Try again." },
  });

  const bumpJobPollGen = (jobId: string): number => {
    const next = (pollGenByJob.get(jobId) ?? 0) + 1;
    pollGenByJob.set(jobId, next);
    return next;
  };

  const cancelJobWatch = (jobId: string): void => {
    bumpJobPollGen(jobId);
    const existing = activeWatchers.get(jobId);
    activeWatchers.delete(jobId);
    if (existing) void existing.stop();
  };

  const cancelAllWatches = (): void => {
    for (const id of [...pollGenByJob.keys()]) {
      bumpJobPollGen(id);
    }
    const handles = [...activeWatchers.values()];
    activeWatchers.clear();
    for (const handle of handles) void handle.stop();
    pendingTurns.clear();
  };

  const requireMember = ():
    | {
        readonly ok: true;
        readonly me: string;
        readonly cityDid: string;
        readonly canManageCity: boolean;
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
    if (!canManageCity) return { ok: false, outcome: coordinatorForbiddenOutcome() };
    return { ok: true, me, cityDid, canManageCity, closed: view.closed !== undefined };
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

  const updateLocal = (
    patch: Partial<LocalDemosState> & {
      readonly clearError?: boolean;
      readonly clearActiveJob?: boolean;
      readonly clearActiveBot?: boolean;
    },
  ): void => {
    const cur = localState.getSnapshot();
    if (patch.activeBotId !== undefined || patch.activeJobId !== undefined || patch.clearActiveBot || patch.clearActiveJob) {
      selectionRevision += 1;
    }
    const nextError = patch.clearError ? undefined : patch.error !== undefined ? patch.error : cur.error;
    const nextActiveJob = patch.clearActiveJob ? undefined : patch.activeJobId !== undefined ? patch.activeJobId : cur.activeJobId;
    const nextActiveBot = patch.clearActiveBot ? undefined : patch.activeBotId !== undefined ? patch.activeBotId : cur.activeBotId;
    const changed =
      patch.byJob ||
      patch.deletedJobs ||
      patch.personalBots ||
      patch.hiddenBots ||
      patch.deviceRemovals ||
      nextActiveJob !== cur.activeJobId ||
      patch.hydrated;
    localState.set({
      syncingHistory: patch.syncingHistory ?? cur.syncingHistory,
      searchRevision: changed ? cur.searchRevision + 1 : cur.searchRevision,
      hydrated: patch.hydrated ?? cur.hydrated,
      connection: patch.connection ?? cur.connection,
      busy: patch.busy ?? cur.busy,
      webEnabled: patch.webEnabled ?? cur.webEnabled,
      disabledPlugins: patch.disabledPlugins ?? cur.disabledPlugins,
      pinnedBots: patch.pinnedBots ?? cur.pinnedBots,
      hiddenBots: patch.hiddenBots ?? cur.hiddenBots,
      unreadBots: patch.unreadBots ?? cur.unreadBots,
      botOrder: patch.botOrder ?? cur.botOrder,
      roster: patch.roster ?? cur.roster,
      scope: patch.scope ?? cur.scope,
      byJob: patch.byJob ?? cur.byJob,
      stars: patch.stars ?? cur.stars,
      reminders: patch.reminders ?? cur.reminders,
      deletedJobs: patch.deletedJobs ?? cur.deletedJobs,
      deviceRemovals: patch.deviceRemovals ?? cur.deviceRemovals,
      personalBots: patch.personalBots ?? cur.personalBots,
      localReceipts: patch.localReceipts ?? cur.localReceipts,
      botStatuses: patch.botStatuses ?? cur.botStatuses,
      memories: patch.memories ?? cur.memories,
      routines: patch.routines ?? cur.routines,
      plugins: patch.plugins ?? cur.plugins,
      ...(nextActiveBot !== undefined ? { activeBotId: nextActiveBot } : {}),
      ...(nextActiveJob !== undefined ? { activeJobId: nextActiveJob } : {}),
      ...(nextError !== undefined ? { error: nextError } : {}),
    });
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
    if (!bus) return localState.getSnapshot().plugins;
    const listed = await bus.listApps().catch(() => [] as readonly AppCommandSummary[]);
    if (revision !== revisionId) return [];
    const filtered = listed.filter((entry) => !SYSTEM_PLUGIN_APPS.has(entry.app));
    if (!disposed) {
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
  };

  const groupChats = createGroups(
    ctx,
    (): DemosSnapshot => state.getSnapshot(),
    () => updateLocal({}),
    () => disposed,
  );
  const allTasks = () => visibleTasks(localState.getSnapshot(), state.getSnapshot().me);
  const learning = createLearning(
    ctx,
    (): DemosSnapshot => state.getSnapshot(),
    allTasks,
    (switched) => {
      if (disposed) return;
      if (!switched) {
        updateLocal({});
        return;
      }
      const snap = state.getSnapshot();
      const chats = allTasks().filter((t) => t.bot === snap.activeBot.id && inChat(t) !== false && matches(t, snap.city ?? "", snap.me));
      const active = chats.find((t) => !t.events.some((e) => e.kind === "routine")) ?? chats[0];
      updateLocal(active ? { activeJobId: active.job, clearError: true } : { clearActiveJob: true, clearError: true });
    },
  );
  function matches(task: DemosTaskDetail, city: string, owner: string) {
    const id = learning.current(city, owner, task.bot);
    return jobGrants.get(task.job)?.projectId === id;
  }
  function rememberProject(job: string, projectId?: string) {
    if (!projectId || !/^[a-f0-9]{24}$/.test(projectId)) return false;
    const previous = jobGrants.get(job);
    jobGrants.set(job, { ...previous, projectId });
    return true;
  }
  const taskRecord = (task: DemosTaskDetail, cityDid: string) => {
    const grants = jobGrants.get(task.job);
    return {
      ...serializeTask(task),
      cityDid,
      ...(grants?.plugins ? { grantedPlugins: [...grants.plugins], grantsKnown: true } : {}),
      ...(grants?.projectId ? { projectId: grants.projectId } : {}),
    };
  };
  const upsertTask = async (task: DemosTaskDetail, persist = true): Promise<void> => {
    const auth = requireMember();
    if (!auth.ok || task.scope !== "self" || task.owner !== auth.me) return;
    const cur = localState.getSnapshot();
    if (cur.deletedJobs.has(task.job)) return;
    const nextMap = new Map(cur.byJob);
    nextMap.set(task.job, task);
    if (nextMap.size > MAX_CACHED_TASKS_ITEMS) {
      const snap = state.getSnapshot();
      const project = selectedProject(snap.learning, snap.activeBot.id);
      const pinned = new Set(project ? recentProjectJobs(project) : []);
      const sorted = [...nextMap.values()].sort(
        (a, b) => Number(pinned.has(b.job)) - Number(pinned.has(a.job)) || b.updatedAt - a.updatedAt || b.createdAt - a.createdAt,
      );
      nextMap.clear();
      for (const item of sorted.slice(0, MAX_CACHED_TASKS_ITEMS)) {
        nextMap.set(item.job, item);
      }
    }
    const statusKey = memoryScope(task.owner, task.bot);
    const status = cur.botStatuses.get(statusKey);
    const updatedStatus =
      status?.job === task.job
        ? new Map(cur.botStatuses).set(statusKey, { ...status, state: task.state, updatedAt: task.updatedAt })
        : undefined;
    updateLocal({ byJob: nextMap, ...(updatedStatus ? { botStatuses: updatedStatus } : {}) });
    if (persist) {
      await ctx.data.write(TASKS_STORE_TYPE, task.job, taskRecord(task, auth.cityDid)).catch(() => {});
    }
    learning.observed(task);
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
      };
    },
    ({ cityDid, me }, { profiles, roster }) => {
      const local = localState.getSnapshot();
      const personalBots = new Map(local.personalBots).set(personalBotScopeKey(cityDid, me), profiles);
      const removed = local.activeBotId && profiles.get(local.activeBotId)?.removed;
      updateLocal({ personalBots, roster, ...(removed ? { clearActiveBot: true, clearActiveJob: true } : {}) });
    },
  );

  const loadLocalState = async (cityDid: string, me: string, revision: number): Promise<void> => {
    const [taskRows, deletedRows, localReceiptRows, memRows, routineRows, connectorRows, deviceBotRows] = await Promise.all([
      ctx.data.read(TASKS_STORE_TYPE).catch(() => []),
      ctx.data.read(DELETED_TASKS_STORE_TYPE).catch(() => []),
      ctx.data.read(LOCAL_RECEIPTS_STORE_TYPE).catch(() => []),
      ctx.data.read(MEMORIES_STORE_TYPE).catch(() => []),
      ctx.data.read(ROUTINES_STORE_TYPE).catch(() => []),
      ctx.data.read(CONNECTORS_STORE_TYPE).catch(() => []),
      ctx.data.read(DEVICE_BOTS).catch(() => []),
    ]);
    if (disposed || revision !== revisionId) return;
    const stars = await clearPreviousHistory({
      data: ctx.data,
      cityDid,
      me,
      taskRows,
      deletedRows,
      localReceiptRows,
      routineRows,
      memRows,
      connectorRows,
      active: () => !disposed && revision === revisionId,
    });
    if (disposed || revision !== revisionId) return;
    const cur = localState.getSnapshot();

    const parsedDeleted: { readonly job: string; readonly deletedAt: number }[] = [];
    for (const row of deletedRows) {
      if (!currentHistory(row.value, cityDid)) continue;
      const job = typeof row.value.job === "string" && row.value.job.trim() ? row.value.job.trim() : row.key.trim();
      if (!job) continue;
      const deletedAt = Number(row.value.deletedAt ?? 0);
      parsedDeleted.push({ job, deletedAt: Number.isFinite(deletedAt) ? deletedAt : 0 });
    }
    parsedDeleted.sort((a, b) => a.deletedAt - b.deletedAt || a.job.localeCompare(b.job));
    const boundedDeleted = parsedDeleted.slice(-MAX_DELETED_TASKS_ITEMS);
    const nextDeleted = new Map(cur.deletedJobs);
    for (const item of boundedDeleted) {
      nextDeleted.set(item.job, item.deletedAt);
    }

    const nextTasks = new Map(cur.byJob);
    for (const row of taskRows) {
      if (!currentHistory(row.value, cityDid)) continue;
      const parsed = parseStoredTask(row.key, row.value, cityDid);
      if (
        parsed &&
        parsed.owner === me &&
        parsed.scope === "self" &&
        !RETIRED_PRESET_BOT_IDS.has(parsed.bot) &&
        !nextDeleted.has(parsed.job) &&
        !nextTasks.has(parsed.job)
      ) {
        nextTasks.set(parsed.job, parsed);
        const projectId = typeof row.value.projectId === "string" ? row.value.projectId : undefined;
        const grants = row.value.grantedPlugins;
        if (Array.isArray(grants) && (!projectId || grants.length > 0 || row.value.grantsKnown === true)) {
          jobGrants.set(parsed.job, { plugins: cleanPluginsList(grants) });
        }
        rememberProject(parsed.job, projectId);
      }
    }
    const nextLocalReceipts = new Map(cur.localReceipts);
    for (const row of localReceiptRows) {
      if (!currentHistory(row.value, cityDid)) continue;
      if (row.key.startsWith("start.") && typeof row.value.requestId === "string") {
        pendingStarts.set(row.key, row.value.requestId);
        continue;
      }
      const parsed = parseStoredLocalReceipt(row.key, row.value);
      if (parsed && parsed.by === me && parsed.scope === "self" && !nextLocalReceipts.has(parsed.key)) {
        nextLocalReceipts.set(parsed.key, parsed);
      }
    }
    const nextRoutines = new Map(cur.routines);
    for (const row of routineRows) {
      if (!currentHistory(row.value, cityDid)) continue;
      const parsed = parseRoutineItem(row.value, row.key);
      if (parsed && parsed.owner === me && !parsed.schedule?.startsWith("after-event:") && !nextRoutines.has(parsed.id)) {
        nextRoutines.set(parsed.id, parsed);
      }
    }

    const reminders = new Map<string, EventReminderSettings>();
    for (const row of connectorRows) {
      if (row.key.startsWith(REMINDERS_PREFIX) && eventReminderSettings.is(row.value))
        reminders.set(row.key, { focus: row.value.focus, topic: row.value.topic });
    }
    const roster = connectorRows.find((row) => row.key === `roster.${prefsKey(cityDid, me)}`)?.value;
    const groups = Object.fromEntries(
      Object.entries(isPlainRecord(roster?.groups) ? roster.groups : {}).flatMap(([id, name]) =>
        typeof name === "string" && name.trim() && name.length <= 48 ? [[id, name]] : [],
      ),
    );
    const savedConnectors = connectorRows.find((r) => r.key === prefsKey(cityDid, me))?.value;
    const loadedDisabledPlugins =
      savedConnectors && Array.isArray(savedConnectors.disabledPlugins)
        ? cleanPluginsList(savedConnectors.disabledPlugins)
        : cur.disabledPlugins;
    const loadedPinnedBots =
      savedConnectors && Array.isArray(savedConnectors.pinnedBots) ? cleanBotIdList(savedConnectors.pinnedBots) : cur.pinnedBots;
    const loadedHiddenBots =
      savedConnectors && Array.isArray(savedConnectors.hiddenBots) ? cleanBotIdList(savedConnectors.hiddenBots) : cur.hiddenBots;
    const loadedUnreadBots =
      savedConnectors && Array.isArray(savedConnectors.unreadBots) ? cleanBotIdList(savedConnectors.unreadBots) : cur.unreadBots;
    const loadedBotOrder =
      savedConnectors && Array.isArray(savedConnectors.botOrder) ? cleanBotIdList(savedConnectors.botOrder) : cur.botOrder;

    rosterSync.load({ cityDid, me }, deviceBotRows);
    groupChats.load(connectorRows, cityDid, me);
    learning.load(deviceBotRows, cityDid, me);
    const nextDeviceRemovals = new Set<string>();
    const nextPersonalBots = new Map<string, Map<string, DemosPersonalBotRecord>>();
    for (const row of deviceBotRows) {
      if (row.key.startsWith("personal.")) {
        const parsedBot = parsePersonalBotRecord(row.value);
        if (
          parsedBot &&
          parsedBot.scopeKey === personalBotScopeKey(cityDid, me) &&
          row.key === personalBotKey(cityDid, me, parsedBot.record.id)
        ) {
          const group = nextPersonalBots.get(parsedBot.scopeKey) ?? new Map<string, DemosPersonalBotRecord>();
          group.set(parsedBot.record.id, parsedBot.record);
          nextPersonalBots.set(parsedBot.scopeKey, group);
        }
        continue;
      }
      if (row.value.removed === true) nextDeviceRemovals.add(row.key);
    }

    updateLocal({
      hydrated: true,
      byJob: nextTasks,
      stars,
      reminders,
      deletedJobs: nextDeleted,
      deviceRemovals: nextDeviceRemovals,
      personalBots: nextPersonalBots,
      localReceipts: nextLocalReceipts,
      memories: readMemories(
        [me],
        memRows.filter((row) => row.value.owner === me && (row.value.cityDid === undefined || row.value.cityDid === cityDid)),
      ),
      webEnabled: savedConnectors?.webEnabled !== false,
      routines: nextRoutines,
      disabledPlugins: loadedDisabledPlugins,
      pinnedBots: loadedPinnedBots,
      hiddenBots: loadedHiddenBots,
      unreadBots: loadedUnreadBots,
      botOrder: loadedBotOrder,
      roster: { main: typeof roster?.main === "string" ? roster.main : "", groups },
    });
    for (const item of nextTasks.values()) {
      void ensureDeliverablePluginsDescribed(item.deliverables);
    }
  };

  let hydratePromise: Promise<void> | undefined;
  const ensureReady = (): Promise<void> => {
    const auth = requireMember();
    const next = auth.ok ? personalBotScopeKey(auth.cityDid, auth.me) : undefined;
    if (next !== identity) {
      identity = next;
      rosterSync.reset();
      revisionId++;
      selectionRevision++;
      agentCheck++;
      cancelAllWatches();
      pendingStarts.clear();
      jobGrants.clear();
      hydratePromise = undefined;
      localState.set(initialLocal());
    }
    if (!auth.ok) return Promise.resolve();
    if (!hydratePromise) hydratePromise = loadLocalState(auth.cityDid, auth.me, revisionId);
    return hydratePromise;
  };

  const searchStatus = deriveKept({ revision: 0, syncing: false }, [localState], (_, local) => ({
    revision: local.searchRevision,
    syncing: local.syncingHistory,
  }));

  const state = deriveKept(EMPTY_SNAPSHOT, [localState, ctx.city.source], (_prev, local, view): DemosSnapshot => {
    const me = view.me ?? "";
    const cityDid = view.did;
    const signedIn = me !== "" && cityDid !== "";
    const canManageCity = signedIn && view.holders.coordinator.includes(me);
    if (!canManageCity || !local.hydrated || identity !== personalBotScopeKey(cityDid, me)) {
      const ready = !signedIn || (view.loaded && !canManageCity);
      return { ...EMPTY_SNAPSHOT, ready, me, city: cityDid || null, canManageCity, cityClosed: view.closed !== undefined };
    }
    const activeOwner = me;

    const eventReminders = local.reminders.get(reminderKey(cityDid, me));
    const allDetails = visibleTasks(local, me);
    const visibleDetails = allDetails.filter((task) => matches(task, cityDid, me));
    const removedHere = (id: string) => local.deviceRemovals.size > 0 && local.deviceRemovals.has(botRemovalKey(cityDid, me, id));
    const { bots, deletedBots, managedBotIds } = projectPersonalBotRoster(
      [...(local.personalBots.get(personalBotScopeKey(cityDid, me))?.values() ?? [])],
      removedHere,
      [...local.botStatuses.values()].filter((s) => s.owner === me && s.hasStudy).map((s) => s.bot),
    );
    const defaultVisibleBot =
      bots.length > 0
        ? projectDockSidebarBots({
            bots,
            pinnedBots: local.pinnedBots,
            hiddenBots: local.hiddenBots,
            botOrder: local.botOrder,
            activeBotId: "",
          }).visible[0]
        : undefined;
    const main = bots.find((bot) => bot.id === local.roster.main) ?? defaultVisibleBot ?? bots[0];
    const activeBot = bots.find((bot) => bot.id === local.activeBotId) ?? main ?? FALLBACK_BOT;

    const grants = resolveBotConnectedPlugins(activeBot, local.plugins, local.disabledPlugins);
    const study = learning.view(
      cityDid,
      me,
      activeBot.id,
      allDetails.filter((task) => !jobGrants.get(task.job)?.projectId || matches(task, cityDid, me)),
      grants.includes("archive") && grants.includes("post"),
      [...(local.memories.get(memoryScope(activeOwner, activeBot.id))?.values() ?? [])].some(
        ({ item }) => item.kind === "article" && item.origin === "owner",
      ),
    );
    const chatDetails = visibleDetails.filter((task) => inChat(task) !== false);
    const tasks = chatDetails.map(toSummary);
    const selected = local.activeJobId !== undefined ? visibleDetails.find((t) => t.job === local.activeJobId) : undefined;
    const currentChat = chatDetails.find((task) => task.bot === activeBot.id && !task.events.some((e) => e.kind === "routine"));
    const restoring = local.syncingHistory && !!study.current;
    const active =
      selected && inChat(selected) === false
        ? (currentChat ?? (restoring ? undefined : chatDetails.find((task) => task.bot === activeBot.id && inChat(task) === true)))
        : (study.current && !selected) || selected?.events.some((e) => e.kind === "routine")
          ? (currentChat ?? (restoring ? undefined : selected))
          : selected;

    const statusRecord: Record<string, DemosBotStatus> = Object.create(null);
    const memories: DemosMemoryItem[] = [];
    for (const bot of bots) {
      const remoteStatus = local.botStatuses.get(memoryScope(activeOwner, bot.id));
      const botJobs = chatDetails.filter((t) => t.bot === bot.id);
      const latestJob = botJobs[0];
      const useRemote =
        !learning.current(cityDid, me, bot.id) &&
        remoteStatus?.job &&
        !jobGrants.get(remoteStatus.job)?.projectId &&
        !local.deletedJobs.has(remoteStatus.job) &&
        (hasOpenTask(remoteStatus.state) || !latestJob || (!hasOpenTask(latestJob.state) && remoteStatus.updatedAt > latestJob.updatedAt));
      const head = useRemote ? remoteStatus : latestJob;
      const summary = botPreviewText(
        useRemote
          ? (remoteStatus?.lastSummary ?? botJobs.find((job) => job.job === remoteStatus?.job)?.text)
          : latestJob?.text || latestJob?.ask,
        head?.job,
      );

      const cached = local.memories.get(memoryScope(activeOwner, bot.id));
      const botMemories = cached ? Array.from(cached.values(), (entry) => entry.item) : [];
      memories.push(...botMemories);
      const routCount = [...local.routines.values()].filter((r) => r.bot === bot.id && r.owner === activeOwner).length;
      statusRecord[bot.id] = {
        bot: bot.id,
        hasOpenWork: visibleDetails.some((task) => task.bot === bot.id && (hasOpenTask(task.state) || hasPendingHandoff(task.events))),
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
    const routines = [...local.routines.values()]
      .filter((r) => visibleBotIds.has(r.bot) && r.owner === activeOwner)
      .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));

    const mergedReceipts = [...local.localReceipts.values()]
      .filter((receipt) => receipt.by === me && receipt.scope === "self")
      .sort((a, b) => b.at - a.at || (a.cid < b.cid ? -1 : a.cid > b.cid ? 1 : 0) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

    return {
      ready: true,
      syncingHistory: local.syncingHistory,
      mode: local.connection === "ready" ? "agent" : "none",
      connection: local.connection,
      busy: local.busy,
      webEnabled: local.webEnabled,
      me,
      city: cityDid !== "" ? cityDid : null,
      cityClosed: view.closed !== undefined,
      canManageCity,
      scope: "self",
      activeBot,
      groups: groupChats.view(cityDid, me),
      ...(bots.includes(activeBot) ? { learning: study } : {}),
      bots,
      deletedBots,
      managedBotIds,
      botStatuses: statusRecord,
      memories,
      routines,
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
      receipts: mergedReceipts,
      ...(active !== undefined ? { active } : {}),
      ...(signedIn && local.error !== undefined ? { error: local.error } : {}),
    };
  });

  const resolveBotAndOwner = (
    requestedBotId?: string,
    requestedScope?: DemosScope,
  ):
    | { readonly ok: true; readonly bot: DemosBot; readonly owner: string; readonly scope: DemosScope }
    | { readonly ok: false; readonly outcome: ActionOutcome<never> } => {
    const auth = requireMember();
    if (!auth.ok) return auth;
    const targetScope: DemosScope = requestedScope ?? "self";
    if (targetScope === "city") {
      return { ok: false, outcome: coordinatorForbiddenOutcome() };
    }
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
      scope: targetScope,
    };
  };

  const canContinueTask = (task: DemosTaskDetail) =>
    canContinueProject(selectedProject(state.getSnapshot().learning, task.bot), jobGrants.get(task.job)?.projectId, task.job);

  const grantsNarrowed = (task: DemosTaskDetail): boolean => {
    const view = state.getSnapshot();
    const bot = view.bots.find((b) => b.id === task.bot);
    if (!bot || task.owner !== view.me || task.scope !== "self") return true;
    const saved = jobGrants.get(task.job);
    if (!saved?.plugins) return bot.restored === true || bot.plugins.length > 0 || view.disabledPlugins.length > 0;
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
      if (task.state === "waiting_approval") void resumeConnectedTask(task);
      if (!task.postDraftId && task.state === "done" && task.events.some((e) => e.kind === "routine")) void receiveInPost(task);
    }
  };

  const applyRemoteSnapshot = async (jobId: string, remote: RemoteAgentGetPayload, appendEvents: boolean): Promise<DemosTaskDetail> => {
    const view = ctx.city.source.getSnapshot();
    if (!requireMember().ok || !remote.owner || remote.owner !== view.me || remote.job !== jobId)
      throw Object.assign(new Error("This conversation is unavailable."), { word: "deny" });
    const existing = localState.getSnapshot().byJob.get(jobId);
    const timing = pendingTurns.get(jobId);
    if (timing) {
      if (timing.seq === undefined) {
        let awaitingPrompt = true;
        for (const event of remote.events) {
          const seq = Number(event.seq);
          if (seq <= timing.after) continue;
          if (event.kind === "done" || event.kind === "error" || event.kind === "stopped") awaitingPrompt = true;
          if (awaitingPrompt && (event.kind === "user" || event.kind === "steer")) {
            timing.seq = seq;
            awaitingPrompt = false;
          }
        }
      }
      if (remote.state !== "running" && remote.state !== "queued") pendingTurns.delete(jobId);
    }
    const fresh = mergeRemoteTaskSnapshot({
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
      remote,
      existing,
      cityDid: view.did,
      now: ctx.clock.now(),
      appendEvents,
    });
    const detail =
      existing?.postDraftId && remote.profile === "writing" && verifiedArticle(fresh) && sameArticle(existing, fresh)
        ? { ...fresh, postDraftId: existing.postDraftId }
        : fresh;
    const revision = revisionId;
    rememberProject(jobId, remote.projectId);
    const project = jobGrants.get(jobId)?.projectId;
    if (project) for (const child of childDrafts(detail)) rememberProject(child, project);
    await upsertTask(detail, true);
    if (revision !== revisionId || disposed) return detail;
    if (remote.profile === "writing") void receiveInPost(detail);
    if (detail.state === "waiting_approval") void resumeConnectedTask(detail);
    for (const job of childDrafts(detail)) {
      const known = localState.getSnapshot().byJob.get(job);
      if ((known && !known.summaryOnly) || activeWatchers.has(job)) continue;
      void openTask(job, false, () => !disposed && revision === revisionId);
    }
    updateLocal({
      clearError: true,
      ...(localState.getSnapshot().connection === "offline" ? { connection: "ready" } : {}),
    });
    return detail;
  };

  let syncBotsStatusRef: () => Promise<void> = async () => {};
  let syncBotBrainRef: (botId: string, markRead?: boolean) => Promise<string | undefined> = async () => undefined;

  const isRunning = (task: DemosTaskDetail): boolean => task.state === "queued" || task.state === "running";
  const needsWatch = (task: DemosTaskDetail): boolean => isRunning(task) || hasPendingHandoff(task.events);

  const refreshOrigin = (task: DemosTaskDetail): void => {
    const latest = [...handoffTurns(task).values()].findLast((entry) => entry.direction === "incoming");
    if (!latest?.fromJob || latest.fromJob === task.job || disposed) return;
    const origin = localState.getSnapshot().byJob.get(latest.fromJob);
    if (!origin || origin.owner !== task.owner || origin.bot !== latest.fromBot) return;
    const request = [...handoffTurns(origin).values()].findLast((entry) => entry.direction === "outgoing" && entry.toJob === task.job);
    if (request?.direction !== "outgoing" || !request.state || request.state === "done" || request.state === task.state) return;
    void watch(origin.job, lastPositiveSeq(origin.events));
  };

  const watchPlaceholder = (jobId: string): DemosTaskDetail => ({
    job: jobId,
    bot: "pol",
    owner: "",
    scope: "self",
    role: "general",
    state: "queued",
    ask: jobId,
    steps: 0,
    tokens: 0,
    plan: [],
    checkpoints: [],
    deliverables: [],
    events: [],
    createdAt: 0,
    updatedAt: 0,
  });

  const watch = (jobId: string, startCursor: number): Promise<void> => {
    if (localState.getSnapshot().deletedJobs.has(jobId)) return Promise.resolve();
    const previous = activeWatchers.get(jobId);
    if (previous) {
      activeWatchers.delete(jobId);
      void previous.stop();
    }
    const gen = bumpJobPollGen(jobId);
    const isCurrent = (): boolean => !disposed && pollGenByJob.get(jobId) === gen;
    let idleDelay = 800;
    let retriedAfterStop = false;
    const initial = localState.getSnapshot().byJob.get(jobId) ?? watchPlaceholder(jobId);
    let handle: TaskWatchHandle | undefined;
    const created = openTaskWatch({
      initial,
      startCursor,
      pause: ctx.clock.pause,
      random: () => randomFraction((count) => ctx.random.bytes(count)),
      onDetach: () => {
        if (handle && activeWatchers.get(jobId) === handle) {
          activeWatchers.delete(jobId);
        }
      },
      fetchSnapshot: async (requestCursor) => {
        const agent = ctx["svc.agent"];
        if (!isCurrent() || !agent || localState.getSnapshot().deletedJobs.has(jobId) || !requireMember().ok) {
          return { kind: "stop" };
        }
        const snap = await agent.call("get", { job: jobId, after: requestCursor });
        if (!isCurrent()) return { kind: "stop" };
        const cached = localState.getSnapshot().byJob.get(jobId);
        if (
          cached?.state === "stopped" &&
          cached.stopReason === "stopped by user" &&
          (snap.state === "queued" || snap.state === "running") &&
          !snap.events.some((event) => Number(event.seq) > requestCursor)
        ) {
          if (retriedAfterStop || !ctx.clock.pause) return { kind: "stop" };
          retriedAfterStop = true;
          return { kind: "continue", detail: cached, nextCursor: requestCursor, delayMs: 200, changed: false };
        }
        retriedAfterStop = false;
        const unchanged = Boolean(cached && requestCursor > 0 && !isRunning(cached) && snap.state === cached.state && !snap.events.length);
        const detail = unchanged && cached ? cached : await applyRemoteSnapshot(jobId, snap, requestCursor > 0);
        if (!isCurrent()) return { kind: "stop" };
        const nextCursor = Math.max(requestCursor, lastPositiveSeq(detail.events));
        if (!isRunning(detail)) {
          if (!unchanged) {
            if (cached?.state !== detail.state) refreshOrigin(detail);
            const current = state.getSnapshot();
            const received =
              current.activeBot.id === detail.bot &&
              current.active?.job === jobId &&
              snap.events.some((event) => event.kind === "handoff" && parseEventJson(event.data)?.phase === "result");
            if (received) void syncBotBrainRef(detail.bot, true).then(syncBotsStatusRef);
            else {
              void syncBotsStatusRef();
              void syncBotBrainRef(detail.bot, false);
            }
          }
          if (!hasPendingHandoff(detail.events)) {
            return { kind: "done", detail, nextCursor, delayMs: 0, changed: !unchanged };
          }
          if (!unchanged) idleDelay = 800;
          const delayMs = idleDelay;
          idleDelay = Math.min(15000, idleDelay * 2);
          return { kind: "continue", detail, nextCursor, delayMs, changed: !unchanged };
        }
        if (
          snap.events.some((event) => {
            if (event.kind !== "tool_result") return false;
            const parsed = parseEventJson(event.data);
            const tool = parsed?.tool;
            return parsed?.memorySynced === true || tool === "memory_save" || tool === "memory_remove" || tool === "skill_save";
          })
        ) {
          void syncMemories(detail.bot);
        }
        return {
          kind: "continue",
          detail,
          nextCursor,
          delayMs: computeAdaptivePollDelayMs(snap, 0),
          changed: true,
        };
      },
    });
    handle = created;
    activeWatchers.set(jobId, created);
    created.start(async () => {});
    return created.closed.then((end) => {
      if (end.kind === "failed" && isCurrent()) {
        const cached = localState.getSnapshot().byJob.get(jobId);
        if (cached && isRunning(cached)) updateLocal({ error: errorMessage(end.error) });
      }
    });
  };

  const followJob = (jobId: string): void => {
    if (disposed) return;
    const task = localState.getSnapshot().byJob.get(jobId);
    void watch(jobId, task ? lastPositiveSeq(task.events) : 0);
  };

  const refreshCachedTask = async (
    agent: NonNullable<DemosCtx["svc.agent"]>,
    cached: DemosTaskDetail,
    current: () => boolean,
  ): Promise<DemosTaskDetail | undefined> => {
    const jobId = cached.job;
    const revision = revisionId;
    const check = agentCheck;
    const remote = await agent.call("get", { job: jobId, after: 0 }).catch(() => undefined);
    if (disposed || revision !== revisionId || check !== agentCheck) return undefined;
    const local = localState.getSnapshot();
    if (local.deletedJobs.has(jobId)) return undefined;
    if (!current() || local.byJob.get(jobId) !== cached) return local.byJob.get(jobId);
    if (!remote) {
      if (needsWatch(cached) && !activeWatchers.has(jobId)) void watch(jobId, lastPositiveSeq(cached.events));
      return cached;
    }
    const detail = await applyRemoteSnapshot(jobId, remote, false);
    if (disposed || revision !== revisionId || check !== agentCheck) return undefined;
    if (needsWatch(detail)) void watch(jobId, lastPositiveSeq(detail.events));
    else cancelJobWatch(jobId);
    return detail;
  };

  const openTask = async (jobId: string, activate: boolean, current: () => boolean = () => true): Promise<DemosTaskDetail | undefined> => {
    const auth = requireMember();
    if (!auth.ok) return undefined;
    const session = revisionId;
    if (localState.getSnapshot().deletedJobs.has(jobId)) return undefined;
    const agent = ctx["svc.agent"];
    const cached = localState.getSnapshot().byJob.get(jobId);
    if (cached && (cached.owner !== auth.me || cached.scope !== "self")) return undefined;
    if (!agent) {
      if (cached && activate) {
        updateLocal({ activeJobId: cached.job, activeBotId: cached.bot, scope: cached.scope, clearError: true });
      }
      return cached;
    }

    if (cached) {
      if (activate) {
        updateLocal({ activeJobId: cached.job, activeBotId: cached.bot, scope: cached.scope, clearError: true });
      }
      const raced = await raceClockPause(refreshCachedTask(agent, cached, current), ctx.clock.pause);
      if (disposed || session !== revisionId || localState.getSnapshot().deletedJobs.has(jobId)) return undefined;
      if (raced.ok) return raced.value;
      const latest = localState.getSnapshot().byJob.get(jobId);
      if (latest && needsWatch(latest) && !activeWatchers.has(jobId)) void watch(jobId, lastPositiveSeq(latest.events));
      return latest;
    }

    if (activate) {
      selectionRevision += 1;
      updateLocal({ busy: true, clearError: true });
    }
    const revision = selectionRevision;
    try {
      const snap = await agent.call("get", { job: jobId, after: 0 });
      if (disposed || session !== revisionId || !current() || localState.getSnapshot().deletedJobs.has(jobId)) return undefined;
      const newer = localState.getSnapshot().byJob.get(jobId);
      const detail = newer ?? (await applyRemoteSnapshot(jobId, snap, false));
      if (activate && revision === selectionRevision && matches(detail, state.getSnapshot().city ?? "", detail.owner)) {
        updateLocal({ activeJobId: detail.job, activeBotId: detail.bot, scope: detail.scope });
      }
      const lastSeq = lastPositiveSeq(detail.events);
      if (needsWatch(detail)) {
        void watch(jobId, lastSeq);
      } else {
        cancelJobWatch(jobId);
      }
      return detail;
    } catch {
      return undefined;
    } finally {
      if (!disposed && activate) updateLocal({ busy: false });
    }
  };

  const open = async (jobId: string, output?: string): Promise<DemosTaskDetail | undefined> => {
    const auth = requireMember();
    if (!auth.ok) return undefined;
    const allowed = (task: DemosTaskDetail) => task.owner === auth.me && matches(task, auth.cityDid, auth.me);
    const known = localState.getSnapshot().byJob.get(jobId);
    if (known && !allowed(known)) return;
    if (output === undefined) {
      const detail = await openTask(jobId, true);
      if (!detail || !allowed(detail)) return;
      void syncMemories(detail.bot);
      return detail;
    }
    if (!output || localState.getSnapshot().deletedJobs.has(jobId)) return undefined;
    const cached = localState.getSnapshot().byJob.get(jobId);
    if (cached?.deliverables.some((item) => item.id === output)) {
      return allowed(cached) && inChat(cached) !== false ? cached : undefined;
    }
    const agent = ctx["svc.agent"];
    if (!agent) return undefined;
    try {
      const remote = await agent.call("get", { job: jobId, after: 0 });
      const current = requireMember();
      if (
        disposed ||
        !current.ok ||
        current.cityDid !== auth.cityDid ||
        current.me !== auth.me ||
        localState.getSnapshot().deletedJobs.has(jobId)
      )
        return undefined;
      const updated = localState.getSnapshot().byJob.get(jobId);
      const task = updated && updated !== cached ? updated : await applyRemoteSnapshot(jobId, remote, false);
      return allowed(task) && task.scope === "self" && inChat(task) !== false ? task : undefined;
    } catch {
      return undefined;
    }
  };

  const resumeCachedRunningWatches = (forceFullSnapshot = false): void => {
    if (!ctx["svc.agent"] || disposed || !requireMember().ok) return;
    const cur = localState.getSnapshot();
    for (const task of cur.byJob.values()) {
      if (cur.deletedJobs.has(task.job)) continue;
      if (needsWatch(task) && !activeWatchers.has(task.job)) {
        void watch(task.job, forceFullSnapshot ? 0 : lastPositiveSeq(task.events));
      }
    }
  };

  let historyLoad: Promise<void> | undefined;
  let projectLoad: { key: string; pending?: Promise<void> } | undefined;
  const restoreProject = (snap: DemosSnapshot) => {
    const agent = ctx["svc.agent"];
    const bot = snap.activeBot.id;
    const project = selectedProject(snap.learning, bot);
    const check = agentCheck;
    const cityDid = snap.city;
    if (!agent || !project || !cityDid || !snap.me || !snap.canManageCity || snap.cityClosed || snap.connection !== "ready") {
      projectLoad = undefined;
      return;
    }
    const jobs = recentProjectJobs(project);
    const key = JSON.stringify([check, cityDid, snap.me, bot, project.id, jobs]);
    if (projectLoad?.key === key) return projectLoad.pending;
    const selection: NonNullable<typeof projectLoad> = { key };
    projectLoad = selection;
    const local = localState.getSnapshot();
    const missing = jobs.filter((id) => !local.byJob.has(id) && !local.deletedJobs.has(id));
    if (!missing.length) return;
    const current = (id: string) => {
      const latest = state.getSnapshot();
      const active = selectedProject(latest.learning, bot);
      const cache = localState.getSnapshot();
      return (
        !disposed &&
        check === agentCheck &&
        projectLoad === selection &&
        latest.me === snap.me &&
        latest.city === cityDid &&
        latest.canManageCity &&
        !latest.cityClosed &&
        active?.id === project.id &&
        active.jobs.includes(id) &&
        !cache.byJob.has(id) &&
        !cache.deletedJobs.has(id)
      );
    };
    const load = async (job: string) => {
      const remote = await agent.call("get", { job, after: 0 }).catch(() => undefined);
      if (
        !remote ||
        remote.job !== job ||
        remote.bot !== bot ||
        remote.owner !== snap.me ||
        remote.projectId !== project.id ||
        remote.holder !== undefined ||
        remote.cap !== undefined ||
        !current(job)
      )
        return;
      const now = Number(remote.events.at(-1)?.at ?? 0);
      const task = mergeRemoteTaskSnapshot({ jobId: job, remote, cityDid, now, appendEvents: false });
      const prior = jobGrants.get(job);
      if (prior && (prior.projectId !== project.id || grantsNarrowed(task))) return;
      if (!rememberProject(job, project.id)) return;
      await upsertTask({ ...task, createdAt: Number(remote.events[0]?.at ?? now) });
      if (!disposed && check === agentCheck && needsWatch(task)) void watch(job, lastPositiveSeq(task.events));
    };
    selection.pending = Promise.allSettled(missing.map(load)).then(() => {
      delete selection.pending;
    });
    return selection.pending;
  };
  const syncTasks = async (agent: NonNullable<DemosCtx["svc.agent"]>, owner: string, cityDid: string, check: number): Promise<void> => {
    resumeCachedRunningWatches();
    await rosterSync.sync({ cityDid, me: owner });
    if (disposed || check !== agentCheck) return;
    const curActiveBotId = state.getSnapshot().activeBot.id;
    await Promise.all([syncBotsStatusRef(), syncBotBrainRef(curActiveBotId, false), learning.sync()]);
    if (disposed || check !== agentCheck) return;

    try {
      const res = await agent.call("list", { owner, limit: MAX_CACHED_TASKS_ITEMS });
      if (disposed || check !== agentCheck) return;
      const curSnap = localState.getSnapshot();
      const deletedSet = curSnap.deletedJobs;
      const curMap = new Map(curSnap.byJob);
      const toPersist: DemosTaskDetail[] = [];
      const toHydrate: string[] = [];

      for (const j of res.jobs) {
        if (j.owner !== owner || deletedSet.has(j.job) || (typeof j.bot === "string" && RETIRED_PRESET_BOT_IDS.has(j.bot))) continue;
        rememberProject(j.job, j.projectId);
        const merged = mergeListedJobSummary({
          summary: j,
          existing: curMap.get(j.job),
          cityDid,
        });
        curMap.set(merged.job, merged);
        toPersist.push(merged);

        if (needsWatch(merged)) {
          if (!activeWatchers.has(merged.job)) {
            void watch(merged.job, lastPositiveSeq(merged.events));
          }
        } else {
          const remoteDelivCount = typeof j.deliverableCount === "number" ? Number(j.deliverableCount) : undefined;
          const remoteCpCount = typeof j.checkpointCount === "number" ? Number(j.checkpointCount) : undefined;
          if (needsRemoteHydration(merged, remoteDelivCount, remoteCpCount)) {
            toHydrate.push(merged.job);
          }
        }
      }
      const nextActiveJob =
        curSnap.activeJobId === undefined
          ? [...curMap.values()]
              .filter(
                (t) =>
                  t.bot === state.getSnapshot().activeBot.id &&
                  t.owner === owner &&
                  matches(t, cityDid, owner) &&
                  (t.summaryOnly || inChat(t) !== false),
              )
              .sort((a, b) => b.updatedAt - a.updatedAt)[0]?.job
          : undefined;
      updateLocal({
        byJob: curMap,
        ...(nextActiveJob !== undefined ? { activeJobId: nextActiveJob } : {}),
        clearError: true,
      });
      for (const item of toPersist.slice(0, 15)) {
        void ctx.data.write(TASKS_STORE_TYPE, item.job, taskRecord(item, cityDid)).catch(() => {});
      }
      const activeIdToRefresh = curSnap.activeJobId ?? nextActiveJob;
      if (activeIdToRefresh && !activeWatchers.has(activeIdToRefresh) && !deletedSet.has(activeIdToRefresh)) {
        toHydrate.unshift(activeIdToRefresh);
      }
      const pending = new Set(toHydrate).values();
      const current = () => !disposed && check === agentCheck;
      const hydrate = async () => {
        for (const id of pending) {
          if (!current()) return;
          const cached = curMap.get(id);
          if (
            cached?.scope !== "self" ||
            cached.owner !== owner ||
            localState.getSnapshot().byJob.get(id) !== cached ||
            activeWatchers.has(id)
          )
            continue;
          await refreshCachedTask(agent, cached, current).catch(() => undefined);
        }
      };
      await Promise.all(Array.from({ length: Math.min(toHydrate.length, HISTORY_CONCURRENCY) }, hydrate));
      if (current()) await restoreProject(state.getSnapshot());
    } catch (err) {
      if (!disposed && check === agentCheck) updateLocal({ error: errorMessage(err) });
    }
  };

  const refresh = async (): Promise<void> => {
    void listPlugins();
    const auth = requireMember();
    if (!auth.ok) return;
    const owner = auth.me;
    const check = ++agentCheck;
    const agent = ctx["svc.agent"];
    if (!agent) {
      updateLocal({ connection: "absent", syncingHistory: false });
      return;
    }
    if (localState.getSnapshot().connection !== "ready") updateLocal({ connection: "checking", syncingHistory: true });
    const pending = agent.call("state", {}).then(
      (reply) => (isAgentStateUnconfigured(reply) ? ("setup" as const) : ("ready" as const)),
      () => "offline" as const,
    );
    const apply = async (connection: Awaited<typeof pending>) => {
      if (disposed || check !== agentCheck) return;
      updateLocal({ connection, syncingHistory: connection !== "offline" });
      if (connection === "offline") return;
      const sync = syncTasks(agent, owner, auth.cityDid, check).finally(() => {
        if (!disposed && check === agentCheck) updateLocal({ syncingHistory: false });
      });
      historyLoad = sync;
      void sync
        .finally(() => {
          if (historyLoad === sync) historyLoad = undefined;
        })
        .catch(() => {});
      await raceClockPause(sync, ctx.clock.pause);
    };
    const timeout = ctx.clock.pause?.(3_000).then(() => "timeout" as const);
    const result = timeout ? await Promise.race([pending, timeout]) : await pending;
    if (result !== "timeout") return apply(result);
    if (disposed || check !== agentCheck) return;
    updateLocal({ connection: "offline", syncingHistory: false });
    void pending.then(apply);
  };

  const draftsActive = async (owner: string, bot?: string) => {
    const active = (r: DemosRoutineItem) => r.owner === owner && (!bot || bot === r.bot) && r.enabled && !!draftSchedule(r.schedule);
    if ([...localState.getSnapshot().routines.values()].some(active)) return true;
    const agent = ctx["svc.agent"];
    if (!agent) return false;
    const response = await agent.call("routine-list", { owner, ...(bot ? { bot } : {}) }).catch(() => undefined);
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
    const targetScope: DemosScope = input.scope ?? "self";
    if (targetScope === "city") return coordinatorForbiddenOutcome();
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
      RETIRED_PRESET_BOT_IDS.has(id) ||
      personalGroup?.has(id) === true ||
      snap.bots.some((item) => item.id === id) ||
      snap.deletedBots.some((item) => item.id === id);
    const generated = `self-${slugBotId(input.name, "bot").slice(0, 34)}-${hexId(ctx.random.bytes(12))}`;
    const id = target?.id ?? (requested ? slugBotId(requested, generated) : generated);
    if (!target && (reserved(id) || defaultBots.some((bot) => bot.id === id))) return refused("This Bot ID is already in use.");
    const plugins = input.plugins !== undefined ? cleanPluginsList(input.plugins) : (existing?.plugins ?? []);
    const savedBot: DemosBot =
      changingRoster && target
        ? target
        : {
            id,
            name: (input.name.trim() || existing?.name || id).slice(0, 120),
            icon: (input.icon?.trim() || existing?.icon || "seal:aegean").slice(0, 48),
            scope: targetScope,
            role: "general",
            prompt: (input.prompt ?? existing?.prompt ?? "").slice(0, 4000),
            plugins,
            ...preferredApps(existing?.preferredApps ?? [], existing?.plugins ?? [], plugins),
            ...(!plugins.length && (existing?.restored || existing?.plugins.length) ? { restored: true } : {}),
            updatedAt: now,
            ...(!defaultBots.some((bot) => bot.id === id) ? { custom: true } : {}),
          };
    if (input.dryRun) return { ok: true, data: { bot: savedBot, dryRun: true } };
    if (existing && (removed || input.plugins)) {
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
        ...(savedBot.restored ? { restored: true } : {}),
        removed,
        updatedAt: now,
      };
      await rosterSync.serial(async () => {
        if (disposed || revision !== revisionId) return;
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
      void rosterSync.sync(auth);
    }
    if (!removed) {
      updateLocal({ activeBotId: id, clearActiveJob: existing === undefined });
    } else if ((localState.getSnapshot().activeBotId ?? snap.activeBot.id) === id) {
      updateLocal({ clearActiveBot: true, clearActiveJob: true });
    }
    if (!removed) retryPendingWork();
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

  const currentGrants = (botId: string, localOnly = false, web?: boolean) => {
    const view = state.getSnapshot();
    const bot = view.bots.find((b) => b.id === botId);
    if (!bot) return;
    const online = !localOnly && (web ?? view.webEnabled);
    return {
      bot: bot.id,
      plugins: [...resolveBotConnectedPlugins(bot, view.plugins, view.disabledPlugins)],
      uses: online ? [...WITH_WEB_USES] : [...NON_WEB_USES],
    };
  };

  const separateAccess = (task: DemosTaskDetail) => {
    const known = jobGrants.get(task.job);
    const bot = state.getSnapshot().bots.find((b) => b.id === task.bot);
    const unknownDevice = !known?.plugins && (known?.projectId || bot?.restored);
    return (!directChat(task) || unknownDevice) && grantsNarrowed(task);
  };

  const chatAccess = async (target: DemosTaskDetail, includeLocalContext = false) => {
    const revision = revisionId;
    const view = state.getSnapshot();
    if (!localState.getSnapshot().plugins.length) await listPlugins();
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
        latest.canManageCity &&
        canContinueTask(target) &&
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

  const wakingConnections = new Set<string>();
  const resumeConnectedTask = async (task: DemosTaskDetail) => {
    const agent = ctx["svc.agent"];
    const pending = pendingInputs(task);
    if (!agent || !pending?.files.every((file) => pending.uploads.includes(file)) || !canContinueTask(task)) return;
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
      const result = await agent.call("approve", {
        ...access.fields,
        job: task.job,
        callId: pending.callId,
        allow: true,
        input: JSON.stringify({ accessReady: true }),
      });
      access.remember();
      const latest = current();
      if (!latest) return;
      const { pending: _pending, question: _question, accessError: _error, ...cleared } = latest;
      await upsertTask({ ...cleared, state: result.state, updatedAt: ctx.clock.now() });
      if (revision === revisionId) followJob(task.job);
    } catch {
      const latest = current();
      if (latest) await upsertTask({ ...latest, accessError: true }, false);
    } finally {
      wakingConnections.delete(key);
    }
  };

  const calendar = eventSource(ctx);
  const turnSettings = async (
    bot: string,
    owner: string,
    city: string,
    project: StudyProject | undefined,
    agent: NonNullable<DemosCtx["svc.agent"]>,
  ) => {
    const revision = revisionId;
    const current = () => {
      const view = state.getSnapshot();
      if (disposed || revision !== revisionId || !view.canManageCity || view.me !== owner || view.city !== city) return false;
      const selected = selectedProject(view.learning, bot);
      return project
        ? !!selected &&
            selected.id === project.id &&
            selected.brief === project.brief &&
            selected.title === project.title &&
            selected.jobs.length === project.jobs.length &&
            selected.jobs.every((id, i) => id === project.jobs[i])
        : !selected;
    };
    if (project) await projectLoad?.pending;
    const verified = await learning.beforeTurn(bot);
    const readJobs = new Set<string>();
    const progressOnly = new Set<string>();
    const readable = (job: string) => {
      const task = localState.getSnapshot().byJob.get(job);
      const source = jobGrants.get(job)?.projectId;
      if (task && grantsNarrowed(task)) {
        if (!project || source !== project.id || (readJobs.has(job) && !progressOnly.has(job))) return false;
        progressOnly.add(job);
      }
      return (
        !!task &&
        current() &&
        (!source || source === project?.id) &&
        !localState.getSnapshot().deletedJobs.has(job) &&
        task.bot === bot &&
        task.owner === owner &&
        task.scope === "self"
      );
    };
    const context = project
      ? await projectContext(project, {
          owner,
          bot,
          readable,
          get: async (job) => {
            readJobs.add(job);
            const live = await agent.call("get", { job, after: 0 });
            if (live.holder !== undefined || live.cap !== undefined) return;
            if (!progressOnly.has(job)) return live;
            if (live.projectId !== project.id) return;
            return { ...live, events: [], deliverables: [] };
          },
          draft: async (job, remote) => {
            const task = localState.getSnapshot().byJob.get(job);
            if (!task?.postDraftId || !canReceiveInPost(state.getSnapshot(), task)) return;
            const live = mergeRemoteTaskSnapshot({ jobId: job, remote, cityDid: city, now: ctx.clock.now(), appendEvents: false });
            if (
              verifiedArticle(live) &&
              sameArticle(task, live) &&
              task.events.findLast((item) => item.kind === "routine")?.data ===
                live.events.findLast((item) => item.kind === "routine")?.data
            )
              return learning.draftTitle(job);
          },
          event: (ref) => {
            const view = state.getSnapshot();
            const target = view.bots.find((item) => item.id === bot);
            if (!target || !resolveBotConnectedPlugins(target, view.plugins, view.disabledPlugins).includes("events")) return;
            return calendar.getSnapshot()?.find(({ event }) => event.ref === ref)?.event.title;
          },
        })
      : undefined;
    const articleStyles = current() && verified ? await learning.styles(bot) : [];
    return {
      current: () => current() && [...readJobs].every(readable),
      fields: {
        ...(context ? { projectContext: context } : {}),
        ...(articleStyles.length ? { articleStyles: [...articleStyles] } : {}),
      },
    };
  };

  const dispatch = async (options: DispatchOptions): Promise<ActionOutcome<DispatchResult>> => {
    const sentAt = performance.now();
    const auth = requireMember();
    if (!auth.ok) return auth.outcome;
    const targetScope: DemosScope = options.scope ?? "self";
    if (targetScope === "city") return coordinatorForbiddenOutcome();

    const snap = state.getSnapshot();
    const resolved = resolveBotAndOwner(options.bot, targetScope);
    if (!resolved.ok) return resolved.outcome;

    const targetBot = resolved.bot;
    const role = "general" as const;
    const botId = targetBot.id;
    const owner = resolved.owner;
    const check = agentCheck;
    const agent = ctx["svc.agent"];
    if (!agent) {
      const msg = "Cloud Agent service is not connected.";
      updateLocal({ error: msg });
      return {
        ok: false,
        error: {
          code: "offline",
          retryable: true,
          messageKey: msg,
          nextStep: "Reconnect to the city server or enable the cloud assistant in Embassy.",
        },
      };
    }

    const project = selectedProject(snap.learning, botId);
    const sameProject = () => selectedProject(state.getSnapshot().learning, botId)?.id === project?.id;
    if (options.fromJob && !canContinueProject(project, jobGrants.get(options.fromJob)?.projectId, options.fromJob)) return changedTask();
    if (
      project &&
      (historyLoad || projectLoad?.pending) &&
      options.keepSelection &&
      options.continueBot &&
      !options.fromJob &&
      !options.includeLocalPluginContext
    ) {
      await historyLoad;
      await projectLoad?.pending;
      const restored = state.getSnapshot();
      if (!sameProject() || disposed || restored.me !== owner || restored.city !== auth.cityDid || restored.activeBot.id !== botId) {
        return changedTask();
      }
      const parent = restored.active;
      if (parent && parent.bot === botId && canContinueTask(parent) && !parent.events.some((e) => e.kind === "routine")) {
        const sent = await steer({
          job: parent.job,
          text: options.ask,
          ...(options.uiLang ? { uiLang: options.uiLang } : {}),
          ...(options.attachments ? { attachments: options.attachments } : {}),
        });
        if (!sent.ok) return sent;
        return { ok: true, data: { job: sent.data.job, state: sent.data.state, bot: botId, owner, scope: "self", role, mode: "agent" } };
      }
    }
    const continueBotFlag = !project && (options.continueBot ?? true);
    const curLocal = localState.getSnapshot();
    const localOnly = options.includeLocalPluginContext === true;

    const selected = state.getSnapshot().activeBot.id === snap.activeBot.id && (!options.keepSelection || snap.activeBot.id === botId);
    const previousActiveJobId = curLocal.activeJobId;
    const optimisticJobId = options.fromJob === undefined && selected ? `__optimistic_${hexId(ctx.random.bytes(6))}` : undefined;
    const optimisticNow = ctx.clock.now();
    if (optimisticJobId) {
      const optimisticTask: DemosTaskDetail = {
        job: optimisticJobId,
        bot: botId,
        owner,
        scope: targetScope,
        role,
        state: "queued",
        ask: options.ask,
        steps: 0,
        tokens: 0,
        plan: [],
        checkpoints: [],
        deliverables: [],
        events: [
          {
            seq: -optimisticNow,
            kind: "user",
            at: optimisticNow,
            data: JSON.stringify({
              text: options.ask,
              attachments: (options.attachments ?? []).map((a) => a.name),
              localContext: options.includeLocalPluginContext === true,
            }),
          },
        ],
        createdAt: optimisticNow,
        updatedAt: optimisticNow,
      };
      const nextByJob = new Map(curLocal.byJob);
      nextByJob.set(optimisticJobId, optimisticTask);
      if (project) jobGrants.set(optimisticJobId, { plugins: [], projectId: project.id });
      updateLocal({ busy: true, byJob: nextByJob, activeBotId: botId, activeJobId: optimisticJobId, clearError: true });
    } else {
      updateLocal({ busy: true, ...(selected ? { activeBotId: botId, clearError: true } : {}) });
    }

    const cleanupOptimistic = (restoreActive: boolean): void => {
      if (!optimisticJobId || disposed) return;
      const nowLocal = localState.getSnapshot();
      const nextByJob = new Map(nowLocal.byJob);
      const had = nextByJob.delete(optimisticJobId);
      jobGrants.delete(optimisticJobId);
      const wasActive = nowLocal.activeJobId === optimisticJobId;
      if (!had && !wasActive) return;
      updateLocal({
        ...(had ? { byJob: nextByJob } : {}),
        ...(restoreActive && wasActive
          ? previousActiveJobId !== undefined
            ? { activeJobId: previousActiveJobId }
            : { clearActiveJob: true }
          : {}),
      });
    };

    try {
      if (localState.getSnapshot().plugins.length === 0) {
        await listPlugins();
      }
      const grants = currentGrants(botId, localOnly, options.web);
      if (!grants) {
        cleanupOptimistic(true);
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
        cleanupOptimistic(true);
        return { ok: false, error: { code: "not_found", field: "bot", retryable: false, messageKey: "No Agent matches that identifier." } };
      }

      const grantedNow = () => {
        const view = state.getSnapshot();
        const bot = view.bots.find((b) => b.id === botId);
        if (!bot || view.me !== auth.me || view.city !== auth.cityDid || !view.canManageCity) return false;
        return JSON.stringify(grants) === JSON.stringify(currentGrants(botId, localOnly, options.web));
      };
      const settings = await turnSettings(botId, owner, auth.cityDid, project, agent);
      const request = {
        ...settings.fields,
        ...grants,
        soul: trimmedSoul,
        continueBot: continueBotFlag,
        owner,
        role,
        ask: options.ask,
        ...(pluginSchemas !== undefined ? { pluginSchemas } : {}),
        ...(allAttachments.length > 0
          ? {
              attachments: allAttachments.map((att) => ({
                name: att.name,
                mime: att.mime,
                ...(att.text !== undefined ? { text: att.text } : {}),
                ...(att.base64 !== undefined ? { base64: att.base64 } : {}),
                ...(att.cid !== undefined ? { cid: att.cid } : {}),
              })),
            }
          : {}),
        ...(options.fromJob !== undefined ? { fromJob: options.fromJob } : {}),
        ...(options.fromCheckpoint !== undefined ? { fromCheckpoint: options.fromCheckpoint } : {}),
      };
      const receiptKey = options.idempotencyKey
        ? undefined
        : `start.${hashCommandInput({ cityDid: auth.cityDid, me: auth.me, request: project ? { ...request, projectContext: project.id } : request })}`;
      const retryId = receiptKey ? pendingStarts.get(receiptKey) : undefined;
      const id = options.idempotencyKey ?? retryId ?? `dm_${hexId(ctx.random.bytes(16))}`;
      if (receiptKey) {
        if (!retryId && pendingStarts.size >= MAX_PENDING_STARTS_ITEMS) {
          throw new Error("Retry a pending request before sending more messages.");
        }
        pendingStarts.set(receiptKey, id);
        await ctx.data.write(LOCAL_RECEIPTS_STORE_TYPE, receiptKey, {
          historyVersion: HISTORY_VERSION,
          cityDid: auth.cityDid,
          requestId: id,
        });
      }
      if (disposed) throw new Error("Assistant was unloaded.");
      const clearPending = async () => {
        if (!receiptKey || pendingStarts.get(receiptKey) !== id) return;
        pendingStarts.delete(receiptKey);
        await ctx.data.remove(LOCAL_RECEIPTS_STORE_TYPE, receiptKey).catch(() => {});
      };
      if (!grantedNow() || !settings.current()) {
        await clearPending();
        cleanupOptimistic(true);
        return sameProject() ? changedGrants() : changedTask();
      }
      const requestId = project ? `dmp_${project.id}_${hashCommandInput({ id })}` : id;
      const started = await agent
        .call("start", { id: requestId, ...request, ...(options.uiLang && { uiLang: options.uiLang }) })
        .catch(async (err: unknown) => {
          if (!retryId && (agentLimitMessage(err) || agentQueueFullMessage(err))) await clearPending();
          throw err;
        });
      if (!disposed) rememberTurn(started.job, sentAt, lastPositiveSeq(localState.getSnapshot().byJob.get(started.job)?.events ?? []));
      await clearPending();
      if (disposed) {
        return {
          ok: false,
          error: { code: "unavailable", retryable: true, messageKey: "Assistant was unloaded." },
        };
      }
      const now = ctx.clock.now();
      if (started.owner !== owner || identity !== personalBotScopeKey(auth.cityDid, auth.me))
        throw new Error("This conversation is unavailable.");
      const resolvedOwner = owner;
      const resolvedScope = targetScope;
      const resolvedRole: AgentRoleId = isAgentRole(started.role) ? started.role : role;
      const resolvedBot = started.bot ?? botId;
      if (resolvedBot !== botId) throw new Error("This conversation is unavailable.");
      const stillHoldingOptimistic = optimisticJobId !== undefined && localState.getSnapshot().activeJobId === optimisticJobId;
      cleanupOptimistic(false);
      jobGrants.set(started.job, { plugins: effectivePlugins, ...(project ? { projectId: project.id } : {}) });
      if (project) await learning.linkTask(project.id, started.job);
      if (disposed || identity !== personalBotScopeKey(auth.cityDid, auth.me)) throw new Error("This conversation is unavailable.");
      const existingSameJob = localState.getSnapshot().byJob.get(started.job);
      if (started.state === "done") {
        const activate = sameProject() && (stillHoldingOptimistic || state.getSnapshot().activeBot.id === botId);
        await openTask(started.job, activate);
        return {
          ok: true,
          data: {
            job: started.job,
            bot: resolvedBot,
            state: started.state,
            mode: "agent",
            owner: resolvedOwner,
            scope: resolvedScope,
            role: resolvedRole,
          },
        };
      }
      const startCursor = existingSameJob ? lastPositiveSeq(existingSameJob.events) : 0;
      const optimisticUserEvent: DemosEventItem = {
        seq: existingSameJob ? -now : 1,
        kind: "user",
        at: now,
        data: JSON.stringify({
          text: options.ask,
          attachments: allAttachments.map((a) => a.name),
          localContext: options.includeLocalPluginContext === true,
        }),
      };
      const detail: DemosTaskDetail = {
        job: started.job,
        bot: resolvedBot,
        owner: resolvedOwner,
        scope: resolvedScope,
        role: resolvedRole,
        state: started.state,
        ask: existingSameJob?.ask ?? options.ask,
        steps: existingSameJob?.steps ?? 0,
        tokens: existingSameJob?.tokens ?? 0,
        plan: existingSameJob?.plan ?? [],
        checkpoints: existingSameJob?.checkpoints ?? [],
        deliverables: existingSameJob?.deliverables ?? [],
        events: existingSameJob ? [...existingSameJob.events, optimisticUserEvent] : [optimisticUserEvent],
        createdAt: existingSameJob?.createdAt ?? now,
        updatedAt: now,
      };
      await upsertTask(detail, true);
      const shouldActivate = sameProject() && (stillHoldingOptimistic || state.getSnapshot().activeBot.id === botId);
      updateLocal({
        ...(check === agentCheck ? { connection: "ready" } : {}),
        ...(shouldActivate ? { activeJobId: started.job, activeBotId: resolvedBot } : {}),
      });
      void watch(started.job, startCursor);
      return {
        ok: true,
        data: {
          job: started.job,
          bot: resolvedBot,
          state: started.state,
          mode: "agent",
          owner: resolvedOwner,
          scope: resolvedScope,
          role: resolvedRole,
        },
      };
    } catch (err) {
      cleanupOptimistic(true);
      const current = check === agentCheck;
      const msg = current ? errorMessage(err) : "Couldn’t send message. Try again.";
      if (!disposed && current) {
        updateLocal({
          ...(isMissingAiKeyText(msg) ? { connection: "setup" } : {}),
          ...(state.getSnapshot().activeBot.id === botId ? { error: msg } : {}),
        });
      }
      return {
        ok: false,
        error: { code: "external_failed", retryable: !agentLimitMessage(err), messageKey: msg },
      };
    } finally {
      if (!disposed) updateLocal({ busy: false });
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

  const answer = async (input: {
    readonly choice: string;
    readonly job?: string;
    readonly callId?: string;
    readonly allow?: boolean;
    readonly skip?: boolean;
  }): Promise<ActionOutcome<{ readonly job: string; readonly callId: string; readonly allow: boolean; readonly state: string }>> => {
    const auth = requireMember();
    if (!auth.ok) return auth.outcome;
    const agent = ctx["svc.agent"];
    if (!agent) {
      return {
        ok: false,
        error: { code: "offline", retryable: true, messageKey: "Cloud Agent service is not connected." },
      };
    }
    const target = resolveTargetTask(input.job);
    if (!target) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No parked question or approval request was found." },
      };
    }
    if (!canContinueTask(target)) return changedTask();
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
    updateLocal({ busy: true, clearError: true });
    try {
      const access = input.skip ? undefined : await chatAccess(target);
      if (!input.skip && (!access?.current() || separateAccess(target) || (allow && !isQuestion && grantsNarrowed(target))))
        return changedGrants();
      if (!isQuestion && overrideInput === undefined) submitted = access;
      const res = await agent.call("approve", {
        ...access?.fields,
        job: target.job,
        callId,
        allow,
        ...(overrideInput !== undefined ? { input: overrideInput } : {}),
      });
      if (!disposed) {
        access?.remember();
        const cleared: DemosTaskDetail = {
          job: target.job,
          bot: target.bot,
          owner: target.owner,
          scope: target.scope,
          role: target.role,
          state: res.state,
          ask: target.ask,
          steps: target.steps,
          tokens: target.tokens,
          ...(target.text !== undefined ? { text: target.text } : {}),
          plan: target.plan,
          checkpoints: target.checkpoints,
          deliverables: target.deliverables,
          events: target.events,
          createdAt: target.createdAt,
          updatedAt: ctx.clock.now(),
        };
        await upsertTask(cleared, true);
        refreshOrigin(cleared);
        if (!input.skip || pendingInputs(target)) void watch(target.job, lastPositiveSeq(target.events));
      }
      return { ok: true, data: { job: target.job, callId, allow, state: res.state } };
    } catch (err) {
      if (submitted?.current() && resolveTargetTask(target.job) === target) {
        const after = lastPositiveSeq(target.events);
        const remote = await agent.call("get", { job: target.job, after }).catch(() => undefined);
        if (
          remote?.job === target.job &&
          remote.owner === auth.me &&
          remote.bot === target.bot &&
          submitted.current() &&
          resolveTargetTask(target.job) === target
        ) {
          const event = remote.events.find(
            (item) => Number(item.seq) > after && (item.kind === "approval_res" || item.kind === "approval_req"),
          );
          const receipt = event?.kind === "approval_res" ? parseEventJson(event.data) : undefined;
          if (
            receipt?.callId === callId &&
            receipt.tool === target.pending?.tool &&
            receipt.approver === auth.me &&
            receipt.allow === allow
          ) {
            submitted.remember();
            const latest = await applyRemoteSnapshot(target.job, remote, true);
            refreshOrigin(latest);
            if (needsWatch(latest)) followJob(target.job);
            return { ok: true, data: { job: target.job, callId, allow, state: latest.state } };
          }
        }
      }
      const msg =
        target.pending?.tool === "personal_memory"
          ? "Couldn’t confirm the change. If this request is still pending, cancel it and check Memories."
          : errorMessage(err);
      if (!disposed) updateLocal({ error: msg });
      return { ok: false, error: { code: "external_failed", retryable: !agentLimitMessage(err), messageKey: msg } };
    } finally {
      if (!disposed) updateLocal({ busy: false });
    }
  };

  const resume = async (input: { readonly job: string; readonly seq: number }): Promise<ActionOutcome<{ job: string; state: string }>> => {
    const auth = requireMember();
    if (!auth.ok) return auth.outcome;
    const target = resolveTargetTask(input.job);
    const agent = ctx["svc.agent"];
    if (!target) return { ok: false, error: { code: "not_found", retryable: false, messageKey: "No task matches that job identifier." } };
    if (target.scope === "city") return coordinatorForbiddenOutcome();
    if (!agent || state.getSnapshot().mode === "none") {
      return { ok: false, error: { code: "offline", retryable: true, messageKey: "Cloud Agent service is not connected." } };
    }
    const expectedOwner = auth.me;
    const canResume = (task: DemosTaskDetail): boolean => {
      const action = recoveryFor(task);
      return action.kind === "resume" && action.seq === input.seq && (!action.after || ctx.clock.now() >= action.after);
    };
    const current = (): boolean => {
      const snap = state.getSnapshot();
      const liveAuth = requireMember();
      return (
        !disposed &&
        liveAuth.ok &&
        snap.canManageCity &&
        !snap.cityClosed &&
        snap.me === auth.me &&
        snap.city === auth.cityDid &&
        state.getSnapshot().bots.some((b) => b.id === target.bot) &&
        canContinueTask(target) &&
        resolveTargetTask(target.job) === target
      );
    };
    if (separateAccess(target)) return changedGrants();
    if (!current() || state.getSnapshot().busy || target.owner !== expectedOwner) return changedTask();
    if (!canResume(target)) return { ok: false, error: { code: "invalid", retryable: false, messageKey: "This task can’t be resumed." } };
    let attempted = false;
    updateLocal({ busy: true, clearError: true });
    try {
      const remote = await agent.call("get", { job: target.job, after: 0 });
      if (!current() || remote.job !== target.job || remote.owner !== target.owner || remote.bot !== target.bot) return changedTask();
      const fresh = mergeRemoteTaskSnapshot({
        jobId: target.job,
        remote,
        existing: target,
        cityDid: auth.cityDid,
        now: ctx.clock.now(),
        appendEvents: false,
      });
      if (!canResume(fresh)) {
        await upsertTask(fresh);
        if (!disposed && (fresh.state === "running" || fresh.state === "queued")) void watch(fresh.job, lastPositiveSeq(fresh.events));
        return changedTask();
      }
      const bot = state.getSnapshot().bots.find((b) => b.id === target.bot);
      if (!bot) return changedTask();
      const access = await chatAccess(fresh);
      if (!access?.current() || !current() || separateAccess(target)) return changedGrants();
      attempted = true;
      const res = await agent.call("say", { ...access.fields, job: target.job, text: `/resume ${input.seq}`, soul: bot.prompt.trim() });
      if (res.job !== target.job) return changedTask();
      if (current()) {
        access.remember();
        const now = ctx.clock.now();
        const { error, stopReason, text, draftText, ...prior } = fresh;
        const event = { seq: -now, kind: "user", at: now, data: JSON.stringify({ text: "Resume", resumeSeq: input.seq }) };
        const resumed = { ...prior, state: res.state, events: [...prior.events, event], updatedAt: now };
        await upsertTask(resumed);
        refreshOrigin(resumed);
        if (!disposed) void watch(target.job, lastPositiveSeq(prior.events));
      }
      return { ok: true, data: { job: res.job, state: res.state } };
    } catch (err) {
      if (attempted && current()) {
        const latest = await openTask(target.job, false, current);
        if (
          latest?.job === target.job &&
          latest.owner === target.owner &&
          latest.bot === target.bot &&
          latest.events.some((e) => e.kind === "user" && e.seq > input.seq && parseEventJson(e.data)?.resumeSeq === input.seq)
        ) {
          refreshOrigin(latest);
          return { ok: true, data: { job: target.job, state: latest.state } };
        }
      }
      const reason = errorMessage(err);
      const detail = isPlainRecord(err) && err.service === "agent" && typeof err.detail === "string" ? err.detail : reason;
      const refusal = ["This task has changed. Open it again.", "This task can’t be resumed."].find((text) => detail.endsWith(text));
      const known = refusal ?? agentLimitMessage(err) ?? (cloudSetupIssue(reason) ? reason : undefined);
      return {
        ok: false,
        error: { code: "external_failed", retryable: !known, messageKey: known ?? "Couldn’t resume. Check the task and try again." },
      };
    } finally {
      if (!disposed) updateLocal({ busy: false });
    }
  };

  const steer = async (input: {
    readonly text: string;
    readonly uiLang?: string;
    readonly job?: string;
    readonly draftRef?: DemosDraftRef;
    readonly attachments?: readonly DemosAttachment[];
    readonly includeLocalPluginContext?: boolean;
  }): Promise<ActionOutcome<{ readonly sent: boolean; readonly job: string; readonly state: string }>> => {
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
    if (target.scope === "city") return coordinatorForbiddenOutcome();

    const agent = ctx["svc.agent"];
    if (!agent) {
      return {
        ok: false,
        error: { code: "offline", retryable: true, messageKey: "Cloud Agent service is not connected." },
      };
    }

    const targetBot = state.getSnapshot().bots.find((b) => b.id === target.bot);
    if (!targetBot)
      return { ok: false, error: { code: "not_found", field: "bot", retryable: false, messageKey: "No Agent matches that identifier." } };

    const project = selectedProject(state.getSnapshot().learning, target.bot);
    if (!canContinueTask(target)) return changedTask();
    const expectedOwner = auth.me;
    const draftUnavailable = {
      ok: false,
      error: { code: "invalid", retryable: false, messageKey: "This draft is unavailable. Reopen it to continue." },
    } as const;
    const selected = input.draftRef && selectedDraft(target, resolveTargetTask(input.draftRef.job), input.draftRef);
    if (input.draftRef) {
      const sourceJob = input.draftRef.job;
      const sourceProject = jobGrants.get(sourceJob)?.projectId;
      if ((sourceProject && sourceProject !== project?.id) || (project && !project.jobs.includes(sourceJob))) return draftUnavailable;
      if (input.includeLocalPluginContext || target.owner !== expectedOwner || !selected) return draftUnavailable;
      if ((input.attachments?.length ?? 0) >= 20)
        return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Remove a file to include this draft." } };
    }

    const pendingApproval =
      target.state === "waiting_approval" && target.pending && target.pending.tool !== "ask_owner" ? target.pending : undefined;
    const isMidRun = target.state === "running" || target.state === "queued";
    const optimisticNow = ctx.clock.now();
    const minSeq = target.events.reduce((min, ev) => Math.min(min, ev.seq), 0);
    const optimisticSeq = Math.min(-optimisticNow, minSeq - 1);
    const optimisticEvent: DemosEventItem = {
      seq: optimisticSeq,
      kind: isMidRun ? "steer" : "user",
      at: optimisticNow,
      data: JSON.stringify({
        text: input.text,
        attachments: (input.attachments ?? []).map((a) => a.name),
        localContext: input.includeLocalPluginContext === true,
      }),
    };
    const { pending: priorPending, question: priorQuestion, error: priorError, stopReason: priorStopReason, ...previousBase } = target;
    const optimisticTarget: DemosTaskDetail = {
      ...previousBase,
      state: isMidRun ? target.state : "queued",
      events: [...target.events, optimisticEvent],
      updatedAt: optimisticNow,
    };
    const optimisticMap = new Map(localState.getSnapshot().byJob);
    optimisticMap.set(target.job, optimisticTarget);
    updateLocal({ busy: true, byJob: optimisticMap, clearError: true });

    let approvalDeclined = false;
    const rollbackOptimistic = (): void => {
      if (disposed) return;
      const nowLocal = localState.getSnapshot();
      const currentEntry = nowLocal.byJob.get(target.job);
      if (!currentEntry) return;
      const nextMap = new Map(nowLocal.byJob);
      if (currentEntry === optimisticTarget) {
        nextMap.set(
          target.job,
          approvalDeclined ? { ...previousBase, state: "running", events: target.events, updatedAt: ctx.clock.now() } : target,
        );
        updateLocal({ byJob: nextMap });
        if (approvalDeclined) void watch(target.job, lastPositiveSeq(target.events));
      } else if (currentEntry.events.some((ev) => ev.seq === optimisticSeq)) {
        nextMap.set(target.job, {
          ...currentEntry,
          events: currentEntry.events.filter((ev) => ev.seq !== optimisticSeq),
        });
        updateLocal({ byJob: nextMap });
      }
    };

    try {
      const access = await chatAccess(target, input.includeLocalPluginContext);
      if (!access?.current()) {
        rollbackOptimistic();
        return changedGrants();
      }
      const { plugins: effectivePlugins, contextAttachments } = access;
      const allAttachments: DemosAttachment[] = [...(input.attachments ?? []), ...contextAttachments].slice(0, 20);
      const trimmedSoul = targetBot.prompt.trim();

      if (input.draftRef) {
        const ref = input.draftRef;
        if (allAttachments.length >= 20) {
          rollbackOptimistic();
          return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Remove a file to include this draft." } };
        }
        const remote = await agent.call("get", { job: ref.job, after: 0 });
        if (
          disposed ||
          remote.job !== ref.job ||
          remote.owner !== target.owner ||
          remote.bot !== target.bot ||
          state.getSnapshot().me !== auth.me ||
          resolveTargetTask(target.job) !== optimisticTarget
        ) {
          rollbackOptimistic();
          return draftUnavailable;
        }
        const fresh = mergeRemoteTaskSnapshot({ jobId: ref.job, remote, cityDid: auth.cityDid, now: ctx.clock.now(), appendEvents: false });
        const draft = selectedDraft(target, fresh, ref);
        if (!draft || !selected || draft.kind !== selected.kind || isGardenSite(selected) !== isGardenSite(draft)) {
          rollbackOptimistic();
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
            rollbackOptimistic();
            return draftUnavailable;
          }
          allAttachments.unshift(...files);
        } else {
          const routineTrigger = fresh.events.findLast((e) => e.kind === "routine");
          const routineRecap = routineTrigger ? recapSource(routineTrigger.data) : undefined;
          const text = deliverableToMarkdown(draft, {
            frontmatter: true,
            hasRoutineRecap: Boolean(routineRecap),
            ...(routineRecap?.event ? { defaultEventRef: routineRecap.event } : {}),
          });
          if (text.length > 200_000) {
            rollbackOptimistic();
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

      if (!canContinueTask(target)) {
        rollbackOptimistic();
        return changedTask();
      }
      if (!access.direct || separateAccess(target)) {
        rollbackOptimistic();
        if (hasOpenTask(target.state) && separateAccess(target)) return changedGrants();
        if (!access.current()) return changedGrants();
        const next = await dispatch({
          bot: target.bot,
          ask: input.text,
          continueBot: false,
          ...(input.includeLocalPluginContext ? { web: false } : {}),
          keepSelection: true,
          ...(input.uiLang ? { uiLang: input.uiLang } : {}),
          attachments: allAttachments,
        });
        return next.ok ? { ok: true, data: { sent: true, job: next.data.job, state: next.data.state } } : next;
      }
      if (!access.current()) {
        rollbackOptimistic();
        return changedGrants();
      }
      if (pendingApproval) {
        await agent.call("approve", {
          job: target.job,
          callId: pendingApproval.callId,
          ...access.fields,
          allow: false,
        });
        approvalDeclined = true;
      }

      const settings = await turnSettings(target.bot, auth.me, auth.cityDid, project, agent);
      if (separateAccess(target) || !access.current() || !settings.current()) {
        rollbackOptimistic();
        return canContinueTask(target) ? changedGrants() : changedTask();
      }
      const res = await agent.call("say", {
        ...settings.fields,
        job: target.job,
        text: input.text,
        ...(input.uiLang && { uiLang: input.uiLang }),
        soul: trimmedSoul,
        ...access.fields,
        ...(allAttachments.length > 0
          ? {
              attachments: allAttachments.map((att) => ({
                name: att.name,
                mime: att.mime,
                ...(att.text !== undefined ? { text: att.text } : {}),
                ...(att.base64 !== undefined ? { base64: att.base64 } : {}),
                ...(att.cid !== undefined ? { cid: att.cid } : {}),
              })),
            }
          : {}),
      });
      if (disposed || identity !== personalBotScopeKey(auth.cityDid, auth.me)) return changedTask();
      if (!isMidRun) rememberTurn(res.job, sentAt, res.job === target.job ? lastPositiveSeq(target.events) : 0);
      if (!disposed && res.job !== target.job) {
        rollbackOptimistic();
        const activate = state.getSnapshot().activeBot.id === target.bot && canContinueTask(target);
        if (!(await openTask(res.job, activate))) followJob(res.job);
        return { ok: true, data: { sent: true, job: res.job, state: res.state } };
      }
      if (!disposed) {
        access.remember();
        const lastSeq = lastPositiveSeq(target.events);
        const now = ctx.clock.now();
        const latest = localState.getSnapshot().byJob.get(target.job);
        const baseEvents = latest ? latest.events.filter((ev) => ev.seq !== optimisticSeq) : target.events;
        const finalEvent: DemosEventItem = {
          seq: optimisticSeq,
          kind: isMidRun ? "steer" : "user",
          at: now,
          data: JSON.stringify({
            text: input.text,
            attachments: allAttachments.map((a) => a.name),
            localContext: input.includeLocalPluginContext === true,
          }),
        };
        await upsertTask(
          {
            ...previousBase,
            ...(latest
              ? {
                  steps: latest.steps,
                  tokens: latest.tokens,
                  plan: latest.plan,
                  checkpoints: latest.checkpoints,
                  deliverables: latest.deliverables,
                  ...(latest.text !== undefined ? { text: latest.text } : {}),
                  ...(latest.draftText !== undefined ? { draftText: latest.draftText } : {}),
                }
              : {}),
            ...(res.state === target.state && priorError !== undefined ? { error: priorError } : {}),
            ...(res.state === target.state && priorStopReason !== undefined ? { stopReason: priorStopReason } : {}),
            ...(res.state === "waiting_approval" && !approvalDeclined && priorPending ? { pending: priorPending } : {}),
            ...(res.state === "waiting_approval" && !approvalDeclined && priorQuestion ? { question: priorQuestion } : {}),
            state: res.state,
            events: [...baseEvents, finalEvent],
            updatedAt: now,
          },
          true,
        );
        void watch(target.job, lastSeq);
      }
      return { ok: true, data: { sent: true, job: target.job, state: res.state } };
    } catch (err) {
      rollbackOptimistic();
      const msg = errorMessage(err);
      if (!disposed) updateLocal({ error: msg });
      return { ok: false, error: { code: "external_failed", retryable: !agentLimitMessage(err), messageKey: msg } };
    } finally {
      if (!disposed) updateLocal({ busy: false });
    }
  };

  const checkpoints = async (
    jobId?: string,
  ): Promise<ActionOutcome<{ readonly job?: string; readonly checkpoints: readonly DemosCheckpoint[] }>> => {
    if (!requireMember().ok) {
      return coordinatorForbiddenOutcome();
    }
    const cur = localState.getSnapshot();
    const targetId = jobId ?? cur.activeJobId;
    if (targetId === undefined) {
      return { ok: true, data: { checkpoints: [] } };
    }
    const agent = ctx["svc.agent"];
    const cached = resolveTargetTask(targetId) ?? (await openTask(targetId, false));
    if (!cached) return { ok: false, error: { code: "not_found", retryable: false, messageKey: "No task matches that job identifier." } };
    if (!canContinueTask(cached)) return changedTask();
    const revision = revisionId;
    if (agent) {
      try {
        const callPromise = agent.call("checkpoints", { job: targetId });
        const res = cached
          ? await (async () => {
              const raced = await raceClockPause(callPromise, ctx.clock.pause);
              return raced.ok ? raced.value : undefined;
            })()
          : await callPromise;
        if (revision !== revisionId) return coordinatorForbiddenOutcome();
        if (!res && cached) {
          return { ok: true, data: { job: cached.job, checkpoints: cached.checkpoints } };
        }
        if (res) {
          const list = parseCheckpointList(res.checkpoints);
          if (cached && !disposed) {
            await upsertTask({ ...cached, checkpoints: list }, true);
          }
          return { ok: true, data: { job: res.job, checkpoints: list } };
        }
      } catch (err) {
        if (cached) return { ok: true, data: { job: cached.job, checkpoints: cached.checkpoints } };
        return {
          ok: false,
          error: { code: "not_found", retryable: false, messageKey: errorMessage(err) },
        };
      }
    }
    if (!cached) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No task matches that job identifier." },
      };
    }
    return { ok: true, data: { job: cached.job, checkpoints: cached.checkpoints } };
  };

  const restore = async (input: {
    readonly seq: number;
    readonly ask?: string;
    readonly job?: string;
  }): Promise<ActionOutcome<{ readonly job: string; readonly restoredSeq: number; readonly state: string }>> => {
    const auth = requireMember();
    if (!auth.ok) return auth.outcome;
    const agent = ctx["svc.agent"];
    if (!agent) {
      return {
        ok: false,
        error: { code: "offline", retryable: true, messageKey: "Cloud Agent service is not connected." },
      };
    }
    const targetId = input.job ?? localState.getSnapshot().activeJobId;
    if (!targetId) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No task or checkpoint matches that identifier." },
      };
    }
    const task = resolveTargetTask(targetId) ?? (await openTask(targetId, false));
    if (!task || separateAccess(task)) return changedGrants();
    if (!canContinueTask(task)) return changedTask();
    const revision = selectionRevision;
    updateLocal({ busy: true, clearError: true });
    try {
      const trimmedAsk = input.ask?.trim();
      const access = trimmedAsk ? await chatAccess(task) : undefined;
      if (trimmedAsk && (!access?.current() || separateAccess(task))) return changedGrants();
      const res = await agent.call("restore", {
        ...access?.fields,
        job: targetId,
        seq: input.seq,
        ...(trimmedAsk ? { ask: trimmedAsk } : {}),
      });
      access?.remember();
      const restoredSeq = Number(res.restoredSeq);
      if (!disposed) {
        const restored = await openTask(res.job, false);
        if (!disposed && revision === selectionRevision && restored?.bot === state.getSnapshot().activeBot.id) {
          updateLocal({ activeJobId: res.job });
        }
      }
      return { ok: true, data: { job: res.job, restoredSeq, state: res.state } };
    } catch (err) {
      const msg = errorMessage(err);
      if (!disposed && revision === selectionRevision) updateLocal({ error: msg });
      return { ok: false, error: { code: "external_failed", retryable: !agentLimitMessage(err), messageKey: msg } };
    } finally {
      if (!disposed) updateLocal({ busy: false });
    }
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
      scope: target.scope,
      fromJob: target.job,
      fromCheckpoint: input.seq,
      continueBot: true,
    });
  };

  const { syncBotsStatus, syncBotBrain, syncMemories, saveMemory, deleteMemory, saveRoutine, deleteRoutine, runRoutine, handoffBot } =
    createBrainOperations({
      ctx,
      selectionRevision: () => selectionRevision,
      isDisposed: () => disposed,
      session: () => revisionId,
      plugins: (bot) => resolveBotConnectedPlugins(bot, state.getSnapshot().plugins, state.getSnapshot().disabledPlugins),
      getLocal: () => localState.getSnapshot(),
      updateLocal,
      resolveScopeOwner,
      resolveBotAndOwner,
      openTask,
      followJob,
      dispatch,
    });
  syncBotsStatusRef = syncBotsStatus;
  syncBotBrainRef = syncBotBrain;

  const runAction = async (input: RunPluginActionInput): Promise<ActionOutcome<RunPluginActionResult>> => {
    const auth = requireMember();
    if (!auth.ok) return auth.outcome;
    return executeGrantedPluginAction({
      ctx,
      snapshot: () => state.getSnapshot(),
      input,
      resolveTargetTask,
      onLocalReceipt: recordLocalReceiptInState,
    });
  };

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
  }): Promise<ActionOutcome<AdoptResult>> => {
    const auth = requireMember();
    if (!auth.ok) return auth.outcome;
    let task = resolveTargetTask(input.job);
    if (!task && input.job !== undefined && ctx["svc.agent"] !== undefined) {
      task = await openTask(input.job, false);
    }
    if (!task) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No deliverable matches that identifier." },
      };
    }
    if (task.scope === "city") return coordinatorForbiddenOutcome();
    const deliverable = task.deliverables.find((d) => d.id === input.deliverableId);
    if (!deliverable) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No deliverable matches that identifier." },
      };
    }
    const open = renderer;
    const bus = ctx.commandBus;
    return adoptDeliverable({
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
      files: ctx.files,
      city: ctx.city.source.getSnapshot(),
      now: ctx.clock.now(),
      task,
      deliverable,
      stillAllowed: () => {
        const current = requireMember();
        const latest = resolveTargetTask(task.job);
        return (
          current.ok &&
          current.me === auth.me &&
          current.cityDid === auth.cityDid &&
          current.closed === auth.closed &&
          current.canManageCity &&
          latest?.state === task.state &&
          latest.owner === task.owner &&
          latest.scope === task.scope &&
          hashCommandInput({ draft: latest.deliverables.find((item) => item.id === deliverable.id) }) ===
            hashCommandInput({ draft: deliverable })
        );
      },
      onLocalReceipt: recordLocalReceiptInState,
      ...(input.target !== undefined ? { target: input.target } : {}),
    });
  };

  const stop = async (
    jobId?: string,
  ): Promise<ActionOutcome<{ readonly stopped: boolean; readonly job: string; readonly state: string }>> => {
    const auth = requireMember();
    if (!auth.ok) return auth.outcome;
    const agent = ctx["svc.agent"];
    if (!agent) {
      return {
        ok: false,
        error: { code: "offline", retryable: true, messageKey: "Cloud Agent service is not connected." },
      };
    }
    const target = resolveTargetTask(jobId);
    if (!target) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No active task to stop." },
      };
    }
    if (target.scope === "city") return coordinatorForbiddenOutcome();
    cancelJobWatch(target.job);
    const gen = pollGenByJob.get(target.job);
    const current = () => {
      if (disposed || gen !== pollGenByJob.get(target.job)) return false;
      const live = requireMember();
      return live.ok && live.me === auth.me && live.cityDid === auth.cityDid;
    };
    try {
      const res = await agent.call("stop", { job: target.job });
      if (current()) {
        const { error, stopReason, draftText, pending, question, ...prior } = target;
        const next = {
          ...prior,
          state: res.state,
          updatedAt: ctx.clock.now(),
          ...(res.state === "stopped" ? { stopReason: "stopped by user" } : {}),
        };
        await upsertTask(next, true);
        if (current()) {
          updateLocal({ clearError: true });
          refreshOrigin(next);
          followJob(target.job);
        }
      }
      return { ok: true, data: { stopped: true, job: target.job, state: res.state } };
    } catch (err) {
      const msg = errorMessage(err);
      if (current()) {
        updateLocal({ error: msg });
        followJob(target.job);
      }
      return { ok: false, error: { code: "external_failed", retryable: true, messageKey: msg } };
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
    cancelJobWatch(jobId);
    const now = ctx.clock.now();
    const nextMap = new Map(cur.byJob);
    nextMap.delete(jobId);

    const nextDeleted = new Map(cur.deletedJobs);
    nextDeleted.set(jobId, now);
    const evictedDeleted: string[] = [];
    if (nextDeleted.size > MAX_DELETED_TASKS_ITEMS) {
      const sortedDeleted = [...nextDeleted.entries()].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]));
      const excess = nextDeleted.size - MAX_DELETED_TASKS_ITEMS;
      for (let i = 0; i < excess; i++) {
        const entry = sortedDeleted[i];
        if (entry) {
          nextDeleted.delete(entry[0]);
          evictedDeleted.push(entry[0]);
        }
      }
    }

    updateLocal({
      byJob: nextMap,
      deletedJobs: nextDeleted,
      ...(cur.activeJobId === jobId ? { clearActiveJob: true } : {}),
    });
    await Promise.all([
      ctx.data.remove(TASKS_STORE_TYPE, jobId).catch(() => {}),
      ctx.data
        .write(DELETED_TASKS_STORE_TYPE, jobId, { historyVersion: HISTORY_VERSION, cityDid: auth.cityDid, job: jobId, deletedAt: now })
        .catch(() => {}),
      ...evictedDeleted.map((evictedId) => ctx.data.remove(DELETED_TASKS_STORE_TYPE, evictedId).catch(() => {})),
    ]);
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
    if (input.scope === "city") return coordinatorForbiddenOutcome();

    const targetScope = "self";
    const expectedOwner = auth.me;
    const snap = state.getSnapshot();
    if (input.connectApp) {
      const { job, callId, app, device } = input.connectApp;
      const request = pendingInputs(snap.active);
      if (
        !request ||
        request.job !== job ||
        request.callId !== callId ||
        !request.apps.includes(app) ||
        snap.active?.bot !== snap.activeBot.id ||
        snap.active.owner !== auth.me ||
        snap.busy ||
        auth.closed ||
        !canContinueTask(snap.active)
      )
        return changedTask();
      const access = appAccess(snap, app);
      if (!access.available || access.device !== device || access.connected) return changedGrants();
      const revision = revisionId;
      const bot = snap.activeBot;
      if (access.grantBot) {
        if (bot.plugins.length >= 32) return changedGrants();
        const saved = await saveBot({ id: bot.id, name: bot.name, plugins: [...bot.plugins, app] });
        if (!saved.ok) return saved;
      }
      if (device) {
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
        return configure({ disabledPlugins: latest.disabledPlugins.filter((id) => id !== app) });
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
        if (latestForBot) nextActiveJobId = latestForBot.job;
        else shouldClearActive = true;
      }
    }

    if (input.mainBot !== undefined || input.botGroup) {
      const { mainBot, botGroup } = input;
      const revision = revisionId;
      const save = async (): Promise<ActionOutcome<never> | undefined> => {
        const current = state.getSnapshot();
        if (disposed || revisionId !== revision || !current.canManageCity || current.cityClosed) return coordinatorForbiddenOutcome();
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
    });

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

    if (nextBot && ctx["svc.agent"] !== undefined && selectionRevision === revision) {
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
      const syncSelection = async (): Promise<void> => {
        const remoteHomeJob = await syncBotBrain(botId, true, current);
        if (!current() || input.clearActive || !remoteHomeJob) return;
        if (nextActiveJobId === remoteHomeJob) {
          const local = localState.getSnapshot();
          const status = local.botStatuses.get(statusKey);
          const task = local.byJob.get(remoteHomeJob);
          if (
            status?.job === remoteHomeJob &&
            task &&
            (status.state === "waiting_approval" || (status.state && status.state !== task.state) || status.updatedAt > task.updatedAt)
          ) {
            await openTask(remoteHomeJob, false, current);
          }
          return;
        }
        if (nextActiveJobId && state.getSnapshot().botStatuses[botId]?.job !== remoteHomeJob) return;
        const home = await openTask(remoteHomeJob, false, current);
        if (current() && home?.bot === botId && home.owner === expectedOwner) {
          updateLocal({ activeJobId: home.job });
        }
      };
      void syncSelection();
      const cached = nextActiveJobId === undefined ? undefined : cur.byJob.get(nextActiveJobId);
      if (cached) {
        if (needsWatch(cached)) {
          if (!activeWatchers.has(cached.job)) void watch(cached.job, lastPositiveSeq(cached.events));
        } else if (needsRemoteHydration(cached) || (!cached.events.length && !cached.deliverables.length && !cached.text)) {
          void openTask(cached.job, false, current);
        }
      }
    }
    if (input.bot !== undefined || input.disabledPlugins !== undefined || input.refresh === true) retryPendingWork();
    if (input.refresh === true) {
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

  const reconcileWake = async (): Promise<void> => {
    const auth = requireMember();
    const agent = ctx["svc.agent"];
    if (disposed || !auth.ok || !agent) return;
    const owner = auth.me;
    const cityDid = auth.cityDid;
    const check = agentCheck;
    const activeId = localState.getSnapshot().activeJobId;
    if (
      activeId &&
      !activeId.startsWith("__optimistic_") &&
      !activeWatchers.has(activeId) &&
      !localState.getSnapshot().deletedJobs.has(activeId)
    ) {
      const cachedActive = localState.getSnapshot().byJob.get(activeId);
      if (cachedActive?.owner === owner && cachedActive.scope === "self") {
        await refreshCachedTask(agent, cachedActive, () => !disposed && check === agentCheck).catch(() => undefined);
      }
    }
    if (disposed || check !== agentCheck) return;
    try {
      const [res] = await Promise.all([agent.call("list", { owner, limit: MAX_CACHED_TASKS_ITEMS }), syncBotsStatusRef()]);
      if (disposed || check !== agentCheck) return;
      const curSnap = localState.getSnapshot();
      const deletedSet = curSnap.deletedJobs;
      const curMap = new Map(curSnap.byJob);
      const toPersist: DemosTaskDetail[] = [];
      const toHydrate: string[] = [];
      let changed = false;

      for (const j of res.jobs) {
        if (j.owner !== owner || deletedSet.has(j.job) || (typeof j.bot === "string" && RETIRED_PRESET_BOT_IDS.has(j.bot))) continue;
        rememberProject(j.job, j.projectId);
        const existing = curMap.get(j.job);
        const keepExisting =
          existing !== undefined && !existing.summaryOnly && existing.state === j.state && Number(j.updatedAt) <= existing.updatedAt;
        const merged = keepExisting
          ? existing
          : mergeListedJobSummary({
              summary: j,
              existing,
              cityDid,
            });
        if (!keepExisting) {
          curMap.set(merged.job, merged);
          toPersist.push(merged);
          changed = true;
        }
        if (needsWatch(merged)) {
          if (!activeWatchers.has(merged.job)) {
            void watch(merged.job, lastPositiveSeq(merged.events));
          }
        } else {
          const remoteDelivCount = typeof j.deliverableCount === "number" ? Number(j.deliverableCount) : undefined;
          const remoteCpCount = typeof j.checkpointCount === "number" ? Number(j.checkpointCount) : undefined;
          if ((existing && isRunning(existing)) || needsRemoteHydration(merged, remoteDelivCount, remoteCpCount)) {
            toHydrate.push(merged.job);
          }
        }
      }
      if (changed || curSnap.connection === "offline") {
        updateLocal({
          ...(changed ? { byJob: curMap } : {}),
          ...(curSnap.connection === "offline" ? { connection: "ready" } : {}),
          clearError: true,
        });
      }
      for (const item of toPersist.slice(0, 15)) {
        void ctx.data.write(TASKS_STORE_TYPE, item.job, taskRecord(item, cityDid)).catch(() => {});
      }
      const current = () => !disposed && check === agentCheck;
      for (const id of new Set(toHydrate)) {
        if (!current()) return;
        const cached = localState.getSnapshot().byJob.get(id);
        if (cached?.scope !== "self" || cached.owner !== owner || activeWatchers.has(id)) continue;
        await refreshCachedTask(agent, cached, current).catch(() => undefined);
      }
    } catch {}
  };

  const wake = (): void => {
    if (disposed || !localState.getSnapshot().hydrated) return;
    if (!requireMember().ok || !ctx["svc.agent"]) return;
    for (const handle of activeWatchers.values()) {
      handle.wake();
    }
    resumeCachedRunningWatches(true);
    retryPendingWork();
    if (wakeFlight) {
      wakeQueued = true;
      return;
    }
    const run = async (): Promise<void> => {
      do {
        wakeQueued = false;
        await reconcileWake();
      } while (wakeQueued && !disposed);
    };
    wakeFlight = run().finally(() => {
      wakeFlight = undefined;
    });
  };

  ctx.effect(() => {
    let sessionKey: string | undefined;
    let lastCityDid: string | undefined;
    const connect = (serviceChanged = false) => {
      if (disposed || !localState.getSnapshot().hydrated) return;
      const auth = requireMember();
      const nextCity = auth.ok ? auth.cityDid : undefined;
      if (lastCityDid !== undefined && lastCityDid !== nextCity) {
        invalidatePluginSchemaCache(ctx.commandBus);
      }
      lastCityDid = nextCity;
      const next = auth.ok ? JSON.stringify([auth.me, auth.cityDid, auth.canManageCity]) : undefined;
      if (!serviceChanged && sessionKey === next) return;
      sessionKey = next;
      agentCheck += 1;
      if (!auth.ok || !ctx["svc.agent"]) {
        updateLocal({ connection: "absent", syncingHistory: false });
        return;
      }
      updateLocal({ connection: "checking", syncingHistory: true });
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
    const stopCity = ctx.city.source.subscribe(() => {
      const auth = requireMember();
      if (identity === (auth.ok ? personalBotScopeKey(auth.cityDid, auth.me) : undefined)) return;
      sessionKey = undefined;
      invalidatePluginSchemaCache(ctx.commandBus);
      if (!ctx.city.source.getSnapshot().loaded) void ctx.city.refresh?.().catch(() => undefined);
      activate();
    });
    const stopServices = ctx.on?.("services/changed", (name) => {
      if (name === "agent") connect(true);
    });
    const stopLink = subscribeHostEvent(ctx, "link/state", (linkState) => {
      if (linkState === "up") wake();
    });
    const cleanups: (() => void)[] = [];
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      const onWindowWake = () => wake();
      window.addEventListener("online", onWindowWake);
      window.addEventListener("focus", onWindowWake);
      cleanups.push(() => {
        window.removeEventListener("online", onWindowWake);
        window.removeEventListener("focus", onWindowWake);
      });
    }
    if (!ctx.city.source.getSnapshot().loaded) void ctx.city.refresh?.().catch(() => undefined);
    activate();
    return () => {
      disposed = true;
      rosterSync.reset();
      learning.dispose();
      cancelAllWatches();
      for (const cleanup of cleanups) cleanup();
      stopLink?.();
      stopServices?.();
      stopCity();
    };
  }, "demos.lifecycle");

  ctx.effect(() => {
    let generation = 0;
    let previous = "";
    let studyScope = "";
    const schedule = () => {
      const pending = ++generation;
      const view = state.getSnapshot().learning;
      if (!view?.enabled || !view.sources.some((source) => source.included)) return;
      void (ctx.clock.pause?.(800) ?? Promise.resolve())
        .then(() => {
          if (disposed || pending !== generation) return;
          const current = state.getSnapshot().learning;
          if (current?.enabled && current.bot === view.bot && current.current === view.current)
            return learning.change({ bot: current.bot, revision: current.revision, type: "refresh" });
        })
        .catch(() => {});
    };
    let stopEdits: (() => void) | undefined;
    const watch = () => {
      const post = ctx["domain.post"];
      if (!stopEdits && post && "edits" in post) stopEdits = post.edits?.subscribe(schedule);
      const snap = state.getSnapshot(),
        study = snap.learning;
      if (!snap.syncingHistory && !snap.busy) restoreProject(snap);
      const selected = study ? JSON.stringify([snap.city, snap.me, study.bot]) : "";
      if (selected !== studyScope) {
        const switched = !!studyScope;
        studyScope = selected;
        if (switched && selected) void learning.sync();
      }
      const key = study
        ? JSON.stringify([
            snap.city,
            snap.me,
            study.bot,
            study.current,
            study.enabled,
            study.sources
              .filter((s) => s.included)
              .map((s) => s.job)
              .sort(),
          ])
        : "";
      if (key === previous) return;
      previous = key;
      schedule();
    };

    const stop = state.subscribe(watch);
    watch();
    return () => {
      generation++;
      stopEdits?.();
      stop();
    };
  }, "demos.review");
  const commands = demosCommands(
    {
      ensureReady,
      ...gardenActions(
        ctx,
        () => state.getSnapshot(),
        (job) => (disposed ? undefined : resolveTargetTask(job)),
      ),
      snapshot: () => state.getSnapshot(),
      search(query, bot) {
        const snap = state.getSnapshot();
        return searchMessages(
          snap,
          allTasks().filter((t) => matches(t, snap.city ?? "", snap.me)),
          query,
          bot,
        );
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
      handoffBot,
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

  return {
    sources: { state, searchStatus, calendar },
    wake,
    readDeck,
    registerSlideRenderer(open) {
      renderer = open;
      return () => {
        if (renderer === open) renderer = undefined;
      };
    },
    groupChat: groupChats.change,
    learning: learning.change,
    commands,
  };
}
