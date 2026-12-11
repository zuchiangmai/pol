import { type ActionOutcome, type AppCommandSummary, cell, deriveKept, localReady } from "@pol/app-kit";
import { type AdoptResult, adoptDeliverable, LOCAL_RECEIPTS_STORE_TYPE, parseStoredLocalReceipt } from "./adopt.ts";
import {
  cleanPluginsList,
  defaultIconForRole,
  hexId,
  mergeCityBots,
  mergePersonalBots,
  parseStoredPersonalBot,
  type StoredPersonalBot,
  serializePersonalBot,
  slugBotId,
} from "./bots.ts";
import { createBrainOperations } from "./brain.ts";
import {
  collectGrantedPluginSchemasFromBus,
  type DemosCtx,
  errorMessage,
  executeGrantedPluginAction,
  fetchMissingDeliverablePluginSummaries,
  isAgentStateUnconfigured,
  personalAiOptedIn,
  probePersonalAiViaBus,
} from "./bus.ts";
import {
  type DispatchOptions,
  type DispatchResult,
  demosCommands,
  type RunPluginActionInput,
  type RunPluginActionResult,
  type SaveBotInput,
} from "./commands.ts";
import {
  type AdoptTarget,
  type AgentRoleId,
  DEFAULT_CITY_BOTS,
  DEFAULT_PERSONAL_BOTS,
  type DemosAttachment,
  type DemosBot,
  type DemosBotStatus,
  type DemosCheckpoint,
  type DemosDeliverable,
  type DemosEventItem,
  type DemosMemoryItem,
  type DemosMode,
  type DemosModel,
  type DemosReceipt,
  type DemosRoutineItem,
  type DemosScope,
  type DemosSnapshot,
  type DemosTaskDetail,
  isAgentRole,
  isAiQuotaText,
  isMissingAiKeyText,
  isPlainRecord,
  SYSTEM_PLUGIN_APPS,
} from "./model.ts";
import {
  finalizePersonalAiDetail,
  mergeListedJobSummary,
  mergeRemoteTaskSnapshot,
  preparePersonalAiMessages,
  type RemoteAgentGetPayload,
} from "./remote.ts";
import {
  BOTS_STORE_TYPE,
  computeAdaptivePollDelayMs,
  DELETED_TASKS_STORE_TYPE,
  lastPositiveSeq,
  MAX_CACHED_TASKS_ITEMS,
  MAX_DELETED_TASKS_ITEMS,
  MAX_WATCH_TRANSIENT_ERRORS,
  MEMORIES_STORE_TYPE,
  needsRemoteHydration,
  parseCheckpointList,
  parseMemoryItem,
  parseRoutineItem,
  parseStoredTask,
  ROUTINES_STORE_TYPE,
  raceClockPause,
  serializeTask,
  TASKS_STORE_TYPE,
  toSummary,
} from "./storage.ts";
import { CityBots, demosBotsUnit, demosReceiptsUnit } from "./units.ts";

export type { DemosCtx };

const NON_WEB_USES = ["records", "blobs", "vision", "art", "sandbox"] as const;
const WITH_WEB_USES = ["records", "blobs", "vision", "web", "art", "sandbox"] as const;

interface LocalDemosState {
  readonly hydrated: boolean;
  readonly mode: DemosMode;
  readonly agentUnconfigured: boolean;
  readonly personalAiBus: boolean;
  readonly busy: boolean;
  readonly webEnabled: boolean;
  readonly scope: DemosScope;
  readonly activeRole: AgentRoleId;
  readonly activeBotId?: string;
  readonly activeJobId?: string;
  readonly byJob: ReadonlyMap<string, DemosTaskDetail>;
  readonly deletedJobs: ReadonlyMap<string, number>;
  readonly localReceipts: ReadonlyMap<string, DemosReceipt>;
  readonly personalBots: ReadonlyMap<string, StoredPersonalBot>;
  readonly botStatuses: ReadonlyMap<string, DemosBotStatus>;
  readonly memories: ReadonlyMap<string, DemosMemoryItem>;
  readonly routines: ReadonlyMap<string, DemosRoutineItem>;
  readonly plugins: readonly AppCommandSummary[];
  readonly error?: string;
}

const FALLBACK_BOT: DemosBot = DEFAULT_PERSONAL_BOTS[0] ?? {
  id: "my-writer",
  name: "Editorial Writer",
  icon: "📝",
  scope: "self",
  role: "editor",
  prompt: "",
  plugins: [],
  updatedAt: 0,
};

const EMPTY_SNAPSHOT: DemosSnapshot = {
  ready: false,
  mode: "none",
  personalAi: false,
  busy: false,
  webEnabled: true,
  me: "",
  city: null,
  cityClosed: false,
  canManageCity: false,
  scope: "self",
  activeRole: "editor",
  activeBot: FALLBACK_BOT,
  bots: DEFAULT_PERSONAL_BOTS,
  botStatuses: {},
  memories: [],
  routines: [],
  plugins: [],
  tasks: [],
  receipts: [],
};

export function demosStudio(ctx: DemosCtx): DemosModel {
  const isPersonalAiActive = (busOptIn = false): boolean => busOptIn || personalAiOptedIn(ctx);
  const modeOf = (agentUnconfigured = false, busOptIn = false): DemosMode => {
    if (ctx["svc.agent"] !== undefined) {
      if (agentUnconfigured && isPersonalAiActive(busOptIn) && ctx["svc.ai"] !== undefined) {
        return "ai";
      }
      return "agent";
    }
    return ctx["svc.ai"] !== undefined ? "ai" : "none";
  };
  const initialCityDid = ctx.city.now().did;
  const receiptSlice = ctx.projections.register(demosReceiptsUnit(initialCityDid));
  const cityBotSlice = ctx.projections.register(demosBotsUnit(initialCityDid));

  const localState = cell<LocalDemosState>({
    hydrated: false,
    mode: modeOf(false, false),
    agentUnconfigured: false,
    personalAiBus: false,
    busy: false,
    webEnabled: true,
    scope: "self",
    activeRole: "editor",
    byJob: new Map(),
    deletedJobs: new Map(),
    localReceipts: new Map(),
    personalBots: new Map(),
    botStatuses: new Map(),
    memories: new Map(),
    routines: new Map(),
    plugins: [],
  });

  let disposed = false;
  const pollGenByJob = new Map<string, number>();
  const activeWatchers = new Set<string>();

  const bumpJobPollGen = (jobId: string): number => {
    const next = (pollGenByJob.get(jobId) ?? 0) + 1;
    pollGenByJob.set(jobId, next);
    return next;
  };

  const cancelJobWatch = (jobId: string): void => {
    bumpJobPollGen(jobId);
    activeWatchers.delete(jobId);
  };

  const cancelAllWatches = (): void => {
    for (const id of [...pollGenByJob.keys()]) {
      bumpJobPollGen(id);
    }
    activeWatchers.clear();
  };

  const updateLocal = (
    patch: Partial<LocalDemosState> & {
      readonly clearError?: boolean;
      readonly clearActiveJob?: boolean;
      readonly clearActiveBot?: boolean;
    },
  ): void => {
    const cur = localState.getSnapshot();
    const nextAgentUnconfigured = patch.agentUnconfigured ?? cur.agentUnconfigured;
    const nextPersonalAiBus = patch.personalAiBus ?? cur.personalAiBus;
    const nextError = patch.clearError ? undefined : patch.error !== undefined ? patch.error : cur.error;
    const nextActiveJob = patch.clearActiveJob ? undefined : patch.activeJobId !== undefined ? patch.activeJobId : cur.activeJobId;
    const nextActiveBot = patch.clearActiveBot ? undefined : patch.activeBotId !== undefined ? patch.activeBotId : cur.activeBotId;
    localState.set({
      hydrated: patch.hydrated ?? cur.hydrated,
      mode: patch.mode ?? modeOf(nextAgentUnconfigured, nextPersonalAiBus),
      agentUnconfigured: nextAgentUnconfigured,
      personalAiBus: nextPersonalAiBus,
      busy: patch.busy ?? cur.busy,
      webEnabled: patch.webEnabled ?? cur.webEnabled,
      scope: patch.scope ?? cur.scope,
      activeRole: patch.activeRole ?? cur.activeRole,
      byJob: patch.byJob ?? cur.byJob,
      deletedJobs: patch.deletedJobs ?? cur.deletedJobs,
      localReceipts: patch.localReceipts ?? cur.localReceipts,
      personalBots: patch.personalBots ?? cur.personalBots,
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

  const probePersonalAiBus = async (): Promise<boolean> => {
    const { probed, opted } = await probePersonalAiViaBus(ctx, localState.getSnapshot().personalAiBus);
    if (probed && !disposed && opted !== localState.getSnapshot().personalAiBus) {
      updateLocal({ personalAiBus: opted });
    }
    return opted;
  };

  const probeAgentUnconfigured = async (): Promise<boolean> => {
    const agent = ctx["svc.agent"];
    if (!agent) {
      if (localState.getSnapshot().agentUnconfigured) {
        updateLocal({ agentUnconfigured: false });
      }
      return false;
    }
    const raced = await raceClockPause(
      agent.call("state", {}).then(
        (res) => ({ ok: true as const, res }),
        () => ({ ok: false as const }),
      ),
      ctx.clock.pause,
    );
    if (!raced.ok || !raced.value.ok) {
      return localState.getSnapshot().agentUnconfigured;
    }
    const unconfigured = isAgentStateUnconfigured(raced.value.res);
    if (!disposed) {
      updateLocal({ agentUnconfigured: unconfigured });
    }
    return unconfigured;
  };

  const recordLocalReceiptInState = (receipt: DemosReceipt): void => {
    const next = new Map(localState.getSnapshot().localReceipts);
    next.set(receipt.key, receipt);
    updateLocal({ localReceipts: next });
  };

  const ensureDeliverablePluginsDescribed = async (deliverables: readonly DemosDeliverable[]): Promise<void> => {
    const fetched = await fetchMissingDeliverablePluginSummaries(ctx.commandBus, localState.getSnapshot().plugins, deliverables);
    mergePluginSummaries(fetched);
  };

  const listPlugins = async (): Promise<readonly AppCommandSummary[]> => {
    const bus = ctx.commandBus;
    if (!bus) return localState.getSnapshot().plugins;
    const listed = await bus.listApps().catch(() => [] as readonly AppCommandSummary[]);
    const filtered = listed.filter((entry) => !SYSTEM_PLUGIN_APPS.has(entry.app));
    if (!disposed) {
      updateLocal({ plugins: filtered });
    }
    return filtered;
  };

  const upsertTask = async (task: DemosTaskDetail, persist = true): Promise<void> => {
    const cur = localState.getSnapshot();
    if (cur.deletedJobs.has(task.job)) return;
    const nextMap = new Map(cur.byJob);
    nextMap.set(task.job, task);
    if (nextMap.size > MAX_CACHED_TASKS_ITEMS) {
      const sorted = [...nextMap.values()].sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
      nextMap.clear();
      for (const item of sorted.slice(0, MAX_CACHED_TASKS_ITEMS)) {
        nextMap.set(item.job, item);
      }
    }
    updateLocal({ byJob: nextMap });
    if (persist) {
      await ctx.data.write(TASKS_STORE_TYPE, task.job, serializeTask(task)).catch(() => {});
    }
    void ensureDeliverablePluginsDescribed(task.deliverables);
  };

  const loadLocalState = async (): Promise<void> => {
    const [taskRows, botRows, deletedRows, localReceiptRows, memRows, routineRows] = await Promise.all([
      ctx.data.read(TASKS_STORE_TYPE).catch(() => []),
      ctx.data.read(BOTS_STORE_TYPE).catch(() => []),
      ctx.data.read(DELETED_TASKS_STORE_TYPE).catch(() => []),
      ctx.data.read(LOCAL_RECEIPTS_STORE_TYPE).catch(() => []),
      ctx.data.read(MEMORIES_STORE_TYPE).catch(() => []),
      ctx.data.read(ROUTINES_STORE_TYPE).catch(() => []),
    ]);
    if (disposed) return;
    const cityDid = ctx.city.source.getSnapshot().did;
    const cur = localState.getSnapshot();

    const parsedDeleted: { readonly job: string; readonly deletedAt: number }[] = [];
    for (const row of deletedRows) {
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
      const parsed = parseStoredTask(row.key, row.value, cityDid);
      if (parsed && !nextDeleted.has(parsed.job) && !nextTasks.has(parsed.job)) {
        nextTasks.set(parsed.job, parsed);
      }
    }
    const nextPersonalBots = new Map(cur.personalBots);
    for (const row of botRows) {
      const parsed = parseStoredPersonalBot(row.key, row.value);
      if (parsed && !nextPersonalBots.has(parsed.id)) {
        nextPersonalBots.set(parsed.id, parsed);
      }
    }
    const nextLocalReceipts = new Map(cur.localReceipts);
    for (const row of localReceiptRows) {
      const parsed = parseStoredLocalReceipt(row.key, row.value);
      if (parsed && !nextLocalReceipts.has(parsed.key)) {
        nextLocalReceipts.set(parsed.key, parsed);
      }
    }
    const nextMemories = new Map(cur.memories);
    for (const row of memRows) {
      const parsed = parseMemoryItem(row.value, row.key);
      if (parsed && !nextMemories.has(parsed.id)) {
        nextMemories.set(parsed.id, parsed);
      }
    }
    const nextRoutines = new Map(cur.routines);
    for (const row of routineRows) {
      const parsed = parseRoutineItem(row.value, row.key);
      if (parsed && !nextRoutines.has(parsed.id)) {
        nextRoutines.set(parsed.id, parsed);
      }
    }

    updateLocal({
      hydrated: true,
      byJob: nextTasks,
      deletedJobs: nextDeleted,
      localReceipts: nextLocalReceipts,
      personalBots: nextPersonalBots,
      memories: nextMemories,
      routines: nextRoutines,
    });
    for (const item of nextTasks.values()) {
      void ensureDeliverablePluginsDescribed(item.deliverables);
    }
  };

  let hydratePromise: Promise<void> | undefined;
  const ensureReady = (): Promise<void> => {
    if (!hydratePromise) {
      hydratePromise = Promise.all([loadLocalState(), localReady(receiptSlice), localReady(cityBotSlice)]).then(() => {
        if (!disposed) updateLocal({ hydrated: true });
      });
    }
    return hydratePromise;
  };

  const state = deriveKept(
    EMPTY_SNAPSHOT,
    [localState, receiptSlice, receiptSlice.status, cityBotSlice, cityBotSlice.status, ctx.city.source],
    (prev, local, receipts, recStatus, cityBotRecords, botStatus, view): DemosSnapshot => {
      if (!local.hydrated || !recStatus.ready || !botStatus.ready) return prev;
      const me = view.me ?? "";
      const cityDid = view.did;
      const coordinators = new Set(view.holders.coordinator);
      const canManageCity = me !== "" && coordinators.has(me);

      const personalBots = mergePersonalBots(local.personalBots);
      const cityBots = canManageCity ? mergeCityBots(cityBotRecords, coordinators) : [];
      const bots: readonly DemosBot[] = [...cityBots, ...personalBots];

      const matchedBot =
        local.activeBotId !== undefined
          ? bots.find((b) => b.id === local.activeBotId)
          : local.scope === "city" && canManageCity
            ? (bots.find((b) => b.scope === "city" && b.role === local.activeRole) ?? cityBots[0])
            : (bots.find((b) => b.scope === "self" && b.role === local.activeRole) ?? personalBots[0]);

      const activeBot: DemosBot = matchedBot ?? personalBots[0] ?? FALLBACK_BOT;
      const effectiveScope: DemosScope =
        local.activeBotId !== undefined ? activeBot.scope : local.scope === "city" && canManageCity ? "city" : activeBot.scope;
      const effectiveRole: AgentRoleId = local.activeBotId !== undefined ? activeBot.role : local.activeRole;

      const visibleDetails = [...local.byJob.values()]
        .filter((task) => {
          if (task.scope === "city" || (cityDid !== "" && task.owner === cityDid)) {
            return canManageCity;
          }
          if (me === "") return task.owner === "";
          return task.owner === "" || task.owner === me;
        })
        .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || a.job.localeCompare(b.job));

      const tasks = visibleDetails.map(toSummary);
      const active = local.activeJobId !== undefined ? visibleDetails.find((t) => t.job === local.activeJobId) : undefined;

      const statusRecord: Record<string, DemosBotStatus> = Object.create(null);
      for (const bot of bots) {
        const remoteStatus = local.botStatuses.get(bot.id);
        const botJobs = visibleDetails.filter((t) => t.bot === bot.id);
        const latestJob = botJobs[0];
        const botMemories = [...local.memories.values()].filter((m) => m.bot === bot.id);
        const memCount = botMemories.length;
        const routCount = [...local.routines.values()].filter((r) => r.bot === bot.id).length;
        const tainted = remoteStatus?.tainted === true || botJobs.some((j) => j.tainted === true) || botMemories.some((m) => m.tainted);
        const owner = bot.scope === "city" ? cityDid : me;
        statusRecord[bot.id] = {
          bot: bot.id,
          owner: remoteStatus?.owner ?? owner,
          ...(remoteStatus?.job ? { job: remoteStatus.job } : latestJob ? { job: latestJob.job } : {}),
          ...(latestJob?.state ? { state: latestJob.state } : remoteStatus?.state ? { state: remoteStatus.state } : {}),
          ...(tainted ? { tainted: true } : {}),
          unread: remoteStatus?.unread ?? 0,
          memoryCount: Math.max(remoteStatus?.memoryCount ?? 0, memCount),
          routineCount: Math.max(remoteStatus?.routineCount ?? 0, routCount),
          ...(remoteStatus?.lastSummary
            ? { lastSummary: remoteStatus.lastSummary }
            : latestJob?.text
              ? { lastSummary: latestJob.text.slice(0, 180) }
              : latestJob
                ? { lastSummary: latestJob.ask.slice(0, 180) }
                : {}),
          ...(remoteStatus?.workspaceSeq !== undefined ? { workspaceSeq: remoteStatus.workspaceSeq } : {}),
          ...(remoteStatus?.workspaceBytes !== undefined ? { workspaceBytes: remoteStatus.workspaceBytes } : {}),
          updatedAt: Math.max(remoteStatus?.updatedAt ?? 0, latestJob?.updatedAt ?? 0),
        };
      }

      const visibleBotIds = new Set(bots.map((b) => b.id));
      const memories = [...local.memories.values()]
        .filter((m) => visibleBotIds.has(m.bot))
        .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
      const routines = [...local.routines.values()]
        .filter((r) => visibleBotIds.has(r.bot))
        .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));

      const receiptMap = new Map<string, DemosReceipt>();
      for (const pubRec of receipts) {
        receiptMap.set(pubRec.key, pubRec);
      }
      for (const locRec of local.localReceipts.values()) {
        if (locRec.by !== "" && me !== "" && locRec.by !== me) continue;
        const prevRec = receiptMap.get(locRec.key);
        if (!prevRec || locRec.at > prevRec.at) {
          receiptMap.set(locRec.key, locRec);
        }
      }
      const mergedReceipts = [...receiptMap.values()].sort(
        (a, b) => b.at - a.at || (a.cid < b.cid ? -1 : a.cid > b.cid ? 1 : 0) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
      );

      return {
        ready: true,
        mode: modeOf(local.agentUnconfigured, local.personalAiBus),
        personalAi: isPersonalAiActive(local.personalAiBus),
        busy: local.busy,
        webEnabled: local.webEnabled,
        me,
        city: cityDid !== "" ? cityDid : null,
        cityClosed: view.closed !== undefined,
        canManageCity,
        scope: effectiveScope,
        activeRole: effectiveRole,
        activeBot,
        bots,
        botStatuses: statusRecord,
        memories,
        routines,
        plugins: local.plugins,
        tasks,
        receipts: mergedReceipts,
        ...(active !== undefined ? { active } : {}),
        ...(local.error !== undefined ? { error: local.error } : {}),
      };
    },
  );

  const resolveBotAndOwner = (
    requestedBotId?: string,
  ):
    | { readonly ok: true; readonly bot: DemosBot; readonly owner: string }
    | { readonly ok: false; readonly outcome: ActionOutcome<never> } => {
    const view = ctx.city.source.getSnapshot();
    const me = view.me ?? "";
    const cityDid = view.did;
    const canManageCity = me !== "" && view.holders.coordinator.includes(me);
    const snap = state.getSnapshot();
    const id = requestedBotId?.trim() || snap.activeBot.id;
    const found = snap.bots.find((b) => b.id === id);
    if (!found) {
      const isCity = DEFAULT_CITY_BOTS.some((b) => b.id === id) || id.startsWith("city-");
      if (isCity && !canManageCity) {
        return {
          ok: false,
          outcome: {
            ok: false,
            error: {
              code: "forbidden",
              field: "bot",
              retryable: false,
              messageKey: "Only coordinators can manage City Agents.",
            },
          },
        };
      }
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
    if (found.scope === "city" && (!canManageCity || !cityDid)) {
      return {
        ok: false,
        outcome: {
          ok: false,
          error: {
            code: "forbidden",
            field: "bot",
            retryable: false,
            messageKey: "Only coordinators can manage City Agents.",
          },
        },
      };
    }
    return {
      ok: true,
      bot: found,
      owner: found.scope === "city" ? cityDid : me,
    };
  };

  const applyRemoteSnapshot = async (jobId: string, remote: RemoteAgentGetPayload, appendEvents: boolean): Promise<DemosTaskDetail> => {
    const view = ctx.city.source.getSnapshot();
    const detail = mergeRemoteTaskSnapshot({
      jobId,
      remote,
      existing: localState.getSnapshot().byJob.get(jobId),
      cityDid: view.did,
      me: view.me ?? "",
      now: ctx.clock.now(),
      appendEvents,
    });
    await upsertTask(detail, true);
    updateLocal({ clearError: true });
    return detail;
  };

  let syncBotsStatusRef: () => Promise<void> = async () => {};
  let syncBotBrainRef: (botId: string, markRead?: boolean) => Promise<string | undefined> = async () => undefined;

  const watch = async (jobId: string, startCursor: number): Promise<void> => {
    if (localState.getSnapshot().deletedJobs.has(jobId)) return;
    const gen = bumpJobPollGen(jobId);
    activeWatchers.add(jobId);
    let cursor = startCursor;
    let consecutiveErrors = 0;
    try {
      while (!disposed && pollGenByJob.get(jobId) === gen) {
        const agent = ctx["svc.agent"];
        if (!agent || localState.getSnapshot().deletedJobs.has(jobId)) return;
        let delayMs = computeAdaptivePollDelayMs();
        try {
          const snap = await agent.call("get", { job: jobId, after: cursor });
          if (disposed || pollGenByJob.get(jobId) !== gen) return;
          consecutiveErrors = 0;
          const detail = await applyRemoteSnapshot(jobId, snap, cursor > 0);
          const lastSeq = lastPositiveSeq(detail.events) || cursor;
          if (lastSeq > cursor) cursor = lastSeq;
          if (detail.state !== "queued" && detail.state !== "running") {
            void syncBotsStatusRef();
            return;
          }
          delayMs = computeAdaptivePollDelayMs(snap, 0);
        } catch (err) {
          if (disposed || pollGenByJob.get(jobId) !== gen) return;
          consecutiveErrors += 1;
          if (consecutiveErrors >= MAX_WATCH_TRANSIENT_ERRORS) {
            updateLocal({ error: errorMessage(err) });
            return;
          }
          delayMs = computeAdaptivePollDelayMs(undefined, consecutiveErrors);
        }
        if (ctx.clock.pause) await ctx.clock.pause(delayMs);
        else return;
      }
    } finally {
      if (pollGenByJob.get(jobId) === gen) {
        activeWatchers.delete(jobId);
      }
    }
  };

  const openTask = async (jobId: string, activate: boolean): Promise<DemosTaskDetail | undefined> => {
    if (localState.getSnapshot().deletedJobs.has(jobId)) return undefined;
    const agent = ctx["svc.agent"];
    const cached = localState.getSnapshot().byJob.get(jobId);
    if (!agent) {
      if (cached && activate) {
        updateLocal({ activeJobId: cached.job, activeBotId: cached.bot, scope: cached.scope, activeRole: cached.role, clearError: true });
      }
      return cached;
    }

    if (cached) {
      if (activate) {
        updateLocal({ activeJobId: cached.job, activeBotId: cached.bot, scope: cached.scope, activeRole: cached.role, clearError: true });
      }
      const raced = await raceClockPause(
        agent.call("get", { job: jobId, after: 0 }).then(
          (value) => ({ fetched: true as const, value }),
          (err: unknown) => ({ fetched: false as const, err }),
        ),
        ctx.clock.pause,
      );
      if (!raced.ok || !raced.value.fetched || disposed) {
        if ((cached.state === "queued" || cached.state === "running") && !activeWatchers.has(jobId)) {
          void watch(jobId, lastPositiveSeq(cached.events));
        }
        return cached;
      }
      const detail = await applyRemoteSnapshot(jobId, raced.value.value, false);
      if (activate) {
        updateLocal({ activeJobId: detail.job, activeBotId: detail.bot, scope: detail.scope, activeRole: detail.role });
      }
      const lastSeq = lastPositiveSeq(detail.events);
      if (detail.state === "queued" || detail.state === "running") {
        void watch(jobId, lastSeq);
      } else {
        cancelJobWatch(jobId);
      }
      return detail;
    }

    if (activate) updateLocal({ busy: true, clearError: true });
    try {
      const snap = await agent.call("get", { job: jobId, after: 0 });
      if (disposed) return undefined;
      const detail = await applyRemoteSnapshot(jobId, snap, false);
      if (activate) {
        updateLocal({ activeJobId: detail.job, activeBotId: detail.bot, scope: detail.scope, activeRole: detail.role });
      }
      const lastSeq = lastPositiveSeq(detail.events);
      if (detail.state === "queued" || detail.state === "running") {
        void watch(jobId, lastSeq);
      } else {
        cancelJobWatch(jobId);
      }
      return detail;
    } catch (err) {
      if (!disposed && activate) updateLocal({ error: errorMessage(err) });
      return undefined;
    } finally {
      if (!disposed && activate) updateLocal({ busy: false });
    }
  };

  const open = (jobId: string): Promise<DemosTaskDetail | undefined> => openTask(jobId, true);

  const resumeCachedRunningWatches = (): void => {
    if (!ctx["svc.agent"] || disposed) return;
    const cur = localState.getSnapshot();
    for (const task of cur.byJob.values()) {
      if (cur.deletedJobs.has(task.job)) continue;
      if ((task.state === "queued" || task.state === "running") && !activeWatchers.has(task.job)) {
        void watch(task.job, lastPositiveSeq(task.events));
      }
    }
  };

  const refresh = async (): Promise<void> => {
    void listPlugins();
    void probePersonalAiBus();
    const agent = ctx["svc.agent"];
    if (!agent) {
      updateLocal({ agentUnconfigured: false });
      return;
    }
    await probeAgentUnconfigured();
    if (disposed) return;
    resumeCachedRunningWatches();
    const curActiveBotId = state.getSnapshot().activeBot.id;
    await Promise.all([syncBotsStatusRef(), syncBotBrainRef(curActiveBotId, false)]);
    if (disposed) return;

    const view = ctx.city.source.getSnapshot();
    const me = view.me ?? "";
    const cityDid = view.did;
    const canManageCity = me !== "" && view.holders.coordinator.includes(me);
    try {
      const calls = [
        agent.call("list", { limit: MAX_CACHED_TASKS_ITEMS }),
        ...(canManageCity && cityDid !== ""
          ? [agent.call("list", { owner: cityDid, limit: MAX_CACHED_TASKS_ITEMS }).catch(() => ({ jobs: [] }))]
          : []),
      ];
      const results = await Promise.all(calls);
      if (disposed) return;
      const curSnap = localState.getSnapshot();
      const deletedSet = curSnap.deletedJobs;
      const curMap = new Map(curSnap.byJob);
      const toPersist: DemosTaskDetail[] = [];
      const toHydrate: string[] = [];

      for (const res of results) {
        for (const j of res.jobs) {
          if (deletedSet.has(j.job)) continue;
          const merged = mergeListedJobSummary({
            summary: j,
            existing: curMap.get(j.job),
            cityDid,
            me,
          });
          curMap.set(merged.job, merged);
          toPersist.push(merged);

          if (merged.state === "queued" || merged.state === "running") {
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
      }
      const nextActiveJob =
        curSnap.activeJobId === undefined
          ? [...curMap.values()].filter((t) => t.bot === state.getSnapshot().activeBot.id).sort((a, b) => b.updatedAt - a.updatedAt)[0]?.job
          : undefined;
      updateLocal({
        byJob: curMap,
        ...(nextActiveJob !== undefined ? { activeJobId: nextActiveJob } : {}),
        clearError: true,
      });
      for (const item of toPersist.slice(0, 15)) {
        void ctx.data.write(TASKS_STORE_TYPE, item.job, serializeTask(item)).catch(() => {});
      }
      const activeIdToRefresh = curSnap.activeJobId ?? nextActiveJob;
      if (activeIdToRefresh && !activeWatchers.has(activeIdToRefresh) && !deletedSet.has(activeIdToRefresh)) {
        toHydrate.push(activeIdToRefresh);
      }
      if (toHydrate.length > 0 && !disposed) {
        const uniqueHydrate = [...new Set(toHydrate)].slice(0, 15);
        await Promise.allSettled(uniqueHydrate.map((id) => openTask(id, false)));
      }
    } catch (err) {
      if (!disposed) updateLocal({ error: errorMessage(err) });
    }
  };

  const saveBot = async (input: SaveBotInput): Promise<ActionOutcome<{ readonly bot: DemosBot; readonly removed?: boolean }>> => {
    const view = ctx.city.source.getSnapshot();
    const me = view.me ?? "";
    const cityDid = view.did;
    const canManageCity = me !== "" && view.holders.coordinator.includes(me);
    const snap = state.getSnapshot();
    const existing = input.id !== undefined ? snap.bots.find((b) => b.id === input.id) : undefined;
    const scope: DemosScope = input.scope ?? existing?.scope ?? "self";
    const role: AgentRoleId = input.role ?? existing?.role ?? "general";

    if (scope === "city") {
      if (!canManageCity || !cityDid) {
        return {
          ok: false,
          error: {
            code: "forbidden",
            field: "scope",
            retryable: false,
            messageKey: "Only coordinators can manage City Agents.",
            nextStep: "Create a Personal Agent or sign in with a coordinator account.",
          },
        };
      }
      if (view.closed !== undefined) {
        return {
          ok: false,
          error: {
            code: "forbidden",
            retryable: false,
            messageKey: "This city is closed to new records.",
          },
        };
      }
    }

    const now = ctx.clock.now();
    const generatedId = `${scope === "city" ? "city" : "my"}-${slugBotId(input.name, hexId(ctx.random.bytes(3)))}`;
    const id = (input.id?.trim() ? slugBotId(input.id, generatedId) : generatedId).slice(0, 64);
    const name = (input.name.trim() || existing?.name || id).slice(0, 120);
    const icon = (input.icon?.trim() || existing?.icon || defaultIconForRole(role, scope)).slice(0, 16);
    const prompt = (input.prompt ?? existing?.prompt ?? "").slice(0, 4000);
    const plugins = input.plugins !== undefined ? cleanPluginsList(input.plugins) : (existing?.plugins ?? []);
    const removed = input.remove === true;

    const savedBot: DemosBot = {
      id,
      name,
      icon,
      scope,
      role,
      prompt,
      plugins,
      updatedAt: now,
      custom: true,
    };

    if (scope === "city") {
      await CityBots.put(ctx.store, {
        key: id,
        to: cityDid,
        body: {
          id,
          name,
          icon,
          role,
          prompt,
          plugins: [...plugins],
          ...(removed ? { removed: true } : {}),
        },
      });
    } else {
      const storedEntry: StoredPersonalBot = {
        id,
        name,
        icon,
        role,
        prompt,
        plugins,
        updatedAt: now,
        removed,
      };
      const nextPersonal = new Map(localState.getSnapshot().personalBots);
      nextPersonal.set(id, storedEntry);
      updateLocal({ personalBots: nextPersonal });
      await ctx.data.write(BOTS_STORE_TYPE, id, serializePersonalBot(storedEntry)).catch(() => {});
    }

    if (!removed) {
      updateLocal({ activeBotId: id, scope, activeRole: role, clearActiveJob: existing === undefined });
    } else if (localState.getSnapshot().activeBotId === id) {
      updateLocal({ clearActiveBot: true, clearActiveJob: true });
    }

    return {
      ok: true,
      data: {
        bot: savedBot,
        ...(removed ? { removed: true } : {}),
      },
    };
  };

  const collectGrantedPluginSchemasAndContext = async (
    grantedPlugins: readonly string[],
    includeLocalContext: boolean,
  ): Promise<{
    readonly pluginSchemas?: string;
    readonly contextAttachments: readonly DemosAttachment[];
  }> => {
    const res = await collectGrantedPluginSchemasFromBus(ctx.commandBus, grantedPlugins, includeLocalContext);
    mergePluginSummaries(res.updatedSummaries);
    return {
      ...(res.pluginSchemas !== undefined ? { pluginSchemas: res.pluginSchemas } : {}),
      contextAttachments: res.contextAttachments,
    };
  };

  const runPersonalAiTurn = async (params: {
    readonly ask: string;
    readonly targetBot: DemosBot;
    readonly botId: string;
    readonly owner: string;
    readonly scope: DemosScope;
    readonly role: AgentRoleId;
    readonly allAttachments: readonly DemosAttachment[];
    readonly includeLocalContext: boolean;
    readonly existingJob?: DemosTaskDetail;
  }): Promise<ActionOutcome<DispatchResult>> => {
    const ai = ctx["svc.ai"];
    if (!ai) {
      const msg = "Cloud Agent and AI services are unavailable.";
      updateLocal({ error: msg });
      return {
        ok: false,
        error: {
          code: "offline",
          retryable: true,
          messageKey: msg,
          nextStep: "Enable Cloud Agent or AI in Services, or reconnect to the city server.",
        },
      };
    }

    updateLocal({ busy: true, activeBotId: params.botId, scope: params.scope, activeRole: params.role, clearError: true });
    try {
      const startedAt = ctx.clock.now();
      const jobId = params.existingJob?.job ?? `ai_${hexId(ctx.random.bytes(6))}`;
      const botMemories = [...localState.getSnapshot().memories.values()].filter((m) => m.bot === params.botId);
      const messages = preparePersonalAiMessages({
        ask: params.ask,
        targetBot: params.targetBot,
        role: params.role,
        botMemories,
        allAttachments: params.allAttachments,
        priorEvents: params.existingJob?.events ?? [],
      });

      const res = await ai.call("chat", { messages: [...messages] });
      if (disposed) {
        return {
          ok: false,
          error: { code: "unavailable", retryable: true, messageKey: "Demos studio was unloaded." },
        };
      }
      const detail = finalizePersonalAiDetail({
        jobId,
        botId: params.botId,
        owner: params.owner,
        scope: params.scope,
        role: params.role,
        ask: params.ask,
        responseText: res.text,
        responseTokens: Number(res.tokens),
        allAttachments: params.allAttachments,
        includeLocalContext: params.includeLocalContext,
        ...(params.existingJob ? { existingJob: params.existingJob } : {}),
        startedAt,
        doneAt: ctx.clock.now(),
        deliverableRandomBytes: ctx.random.bytes(4),
      });
      await upsertTask(detail, true);
      updateLocal({ activeJobId: jobId, activeBotId: params.botId });
      return {
        ok: true,
        data: {
          job: jobId,
          bot: params.botId,
          state: "done",
          mode: "ai",
          owner: params.owner,
          scope: params.scope,
          role: params.role,
        },
      };
    } catch (err) {
      const msg = errorMessage(err);
      if (!disposed) updateLocal({ error: msg });
      return {
        ok: false,
        error: { code: "external_failed", retryable: true, messageKey: msg },
      };
    } finally {
      if (!disposed) updateLocal({ busy: false });
    }
  };

  const dispatch = async (options: DispatchOptions): Promise<ActionOutcome<DispatchResult>> => {
    const view = ctx.city.source.getSnapshot();
    const me = view.me ?? "";
    const cityDid = view.did;
    const canManageCity = me !== "" && view.holders.coordinator.includes(me);
    const snap = state.getSnapshot();

    let selectedBot: DemosBot | undefined;
    if (options.bot !== undefined && options.bot.trim() !== "") {
      const requestedId = options.bot.trim();
      const cityDefaultMatch = DEFAULT_CITY_BOTS.some((b) => b.id === requestedId) || requestedId.startsWith("city-");
      selectedBot = snap.bots.find((b) => b.id === requestedId);
      if (!selectedBot && cityDefaultMatch && !canManageCity) {
        return {
          ok: false,
          error: {
            code: "forbidden",
            field: "bot",
            retryable: false,
            messageKey: "Only coordinators can dispatch City Agent tasks.",
            nextStep: "Use a Personal Agent or sign in with a coordinator account.",
          },
        };
      }
    }

    const scope: DemosScope = options.scope ?? selectedBot?.scope ?? snap.scope;
    if (scope === "city" && (!canManageCity || !cityDid)) {
      return {
        ok: false,
        error: {
          code: "forbidden",
          field: "scope",
          retryable: false,
          messageKey: "Only coordinators can dispatch City Agent tasks.",
          nextStep: "Switch to a Personal Agent or sign in with a coordinator account.",
        },
      };
    }

    const role: AgentRoleId = options.role ?? selectedBot?.role ?? snap.activeRole;
    const targetBot: DemosBot =
      selectedBot ??
      (options.scope !== undefined || options.role !== undefined
        ? (snap.bots.find((b) => b.scope === scope && b.role === role) ?? snap.bots.find((b) => b.scope === scope) ?? snap.activeBot)
        : snap.activeBot);

    const botId = options.bot?.trim() || targetBot.id;
    const owner = scope === "city" ? cityDid : me;
    const agent = ctx["svc.agent"];

    const { pluginSchemas, contextAttachments } = await collectGrantedPluginSchemasAndContext(
      targetBot.plugins,
      options.includeLocalPluginContext === true,
    );
    const allAttachments: readonly DemosAttachment[] = [...(options.attachments ?? []), ...contextAttachments].slice(0, 20);
    const trimmedSoul = targetBot.prompt.trim();

    const curLocal = localState.getSnapshot();
    const existingForBot =
      options.fromJob === undefined && options.continueBot !== false
        ? [...curLocal.byJob.values()].filter((t) => t.bot === botId && t.scope === scope).sort((a, b) => b.updatedAt - a.updatedAt)[0]
        : undefined;
    const isBotTainted =
      existingForBot?.tainted === true ||
      curLocal.botStatuses.get(botId)?.tainted === true ||
      [...curLocal.memories.values()].some((m) => m.bot === botId && m.tainted);

    const shouldSpecifyUses = options.web !== undefined || !curLocal.webEnabled || isBotTainted;
    const effectiveWeb = !isBotTainted && options.includeLocalPluginContext !== true && (options.web ?? curLocal.webEnabled);
    const usesList = shouldSpecifyUses ? (effectiveWeb ? [...WITH_WEB_USES] : [...NON_WEB_USES]) : undefined;
    const continueBotFlag = options.continueBot ?? true;

    const [agentUnconfigured, hasPersonalAi] = await Promise.all([
      agent ? probeAgentUnconfigured() : Promise.resolve(false),
      probePersonalAiBus(),
    ]);
    const preferPersonalAi = agent !== undefined && agentUnconfigured && hasPersonalAi && ctx["svc.ai"] !== undefined;

    if (agent && !preferPersonalAi) {
      updateLocal({ busy: true, activeBotId: botId, scope, activeRole: role, clearError: true });
      let fallThroughToPersonalAi = false;
      try {
        const clientId = options.idempotencyKey ?? `dm_${hexId(ctx.random.bytes(6))}`;
        const started = await agent.call("start", {
          id: clientId,
          bot: botId,
          ...(trimmedSoul !== "" ? { soul: trimmedSoul } : {}),
          continueBot: continueBotFlag,
          ...(owner !== "" ? { owner } : {}),
          role,
          ...(usesList !== undefined ? { uses: usesList } : {}),
          ask: options.ask,
          ...(targetBot.plugins.length > 0 ? { plugins: [...targetBot.plugins] } : {}),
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
        });
        if (disposed) {
          return {
            ok: false,
            error: { code: "unavailable", retryable: true, messageKey: "Demos studio was unloaded." },
          };
        }
        const now = ctx.clock.now();
        const resolvedOwner = started.owner ?? owner;
        const resolvedRole: AgentRoleId = isAgentRole(started.role) ? started.role : role;
        const resolvedBot = started.bot ?? botId;
        const existingSameJob = localState.getSnapshot().byJob.get(started.job);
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
          scope,
          role: resolvedRole,
          state: started.state,
          ask: existingSameJob?.ask ?? options.ask,
          steps: existingSameJob?.steps ?? 0,
          tokens: existingSameJob?.tokens ?? 0,
          ...(existingSameJob?.tainted === true || isBotTainted ? { tainted: true } : {}),
          plan: existingSameJob?.plan ?? [],
          checkpoints: existingSameJob?.checkpoints ?? [],
          deliverables: existingSameJob?.deliverables ?? [],
          events: existingSameJob ? [...existingSameJob.events, optimisticUserEvent] : [optimisticUserEvent],
          createdAt: existingSameJob?.createdAt ?? now,
          updatedAt: now,
        };
        await upsertTask(detail, true);
        updateLocal({ activeJobId: started.job, activeBotId: resolvedBot });
        void watch(started.job, startCursor);
        return {
          ok: true,
          data: {
            job: started.job,
            bot: resolvedBot,
            state: started.state,
            mode: "agent",
            owner: resolvedOwner,
            scope,
            role: resolvedRole,
          },
        };
      } catch (err) {
        const msg = errorMessage(err);
        if ((isMissingAiKeyText(msg) || isAiQuotaText(msg)) && isPersonalAiActive(hasPersonalAi) && ctx["svc.ai"] !== undefined) {
          if (!disposed) updateLocal({ agentUnconfigured: true, mode: "ai", clearError: true });
          fallThroughToPersonalAi = true;
        } else {
          if (!disposed) updateLocal({ error: msg });
          return {
            ok: false,
            error: { code: "external_failed", retryable: true, messageKey: msg },
          };
        }
      } finally {
        if (!disposed && !fallThroughToPersonalAi) updateLocal({ busy: false });
      }
    }

    const activeAiJob =
      curLocal.activeJobId !== undefined && existingForBot?.job === curLocal.activeJobId && existingForBot.job.startsWith("ai_")
        ? existingForBot
        : undefined;
    return runPersonalAiTurn({
      ask: options.ask,
      targetBot,
      botId,
      owner,
      scope,
      role,
      allAttachments,
      includeLocalContext: options.includeLocalPluginContext === true,
      ...(activeAiJob ? { existingJob: activeAiJob } : {}),
    });
  };

  const resolveTargetTask = (jobId?: string): DemosTaskDetail | undefined => {
    const cur = localState.getSnapshot();
    const id = jobId ?? cur.activeJobId;
    return id !== undefined ? cur.byJob.get(id) : undefined;
  };

  const answer = async (input: {
    readonly choice: string;
    readonly job?: string;
    readonly callId?: string;
    readonly allow?: boolean;
  }): Promise<ActionOutcome<{ readonly job: string; readonly callId: string; readonly allow: boolean; readonly state: string }>> => {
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
    const callId = input.callId ?? target.question?.callId ?? target.pending?.callId;
    if (!callId) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No parked question or approval request was found." },
      };
    }
    const allow = input.allow ?? true;
    const trimmedChoice = input.choice.trim();
    const isQuestion = target.question !== undefined || target.pending?.tool === "ask_owner";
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
    if (isQuestion) {
      if (trimmedChoice !== "") {
        overrideInput = JSON.stringify({ answer: trimmedChoice });
      }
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

    updateLocal({ busy: true, clearError: true });
    try {
      const res = await agent.call("approve", {
        job: target.job,
        callId,
        allow,
        ...(overrideInput !== undefined ? { input: overrideInput } : {}),
      });
      if (!disposed) {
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
          ...(target.tainted === true ? { tainted: true } : {}),
          ...(target.error !== undefined ? { error: target.error } : {}),
          plan: target.plan,
          checkpoints: target.checkpoints,
          deliverables: target.deliverables,
          events: target.events,
          createdAt: target.createdAt,
          updatedAt: ctx.clock.now(),
        };
        await upsertTask(cleared, true);
        const lastSeq = lastPositiveSeq(target.events);
        void watch(target.job, lastSeq);
      }
      return { ok: true, data: { job: target.job, callId, allow, state: res.state } };
    } catch (err) {
      const msg = errorMessage(err);
      if (!disposed) updateLocal({ error: msg });
      return { ok: false, error: { code: "external_failed", retryable: true, messageKey: msg } };
    } finally {
      if (!disposed) updateLocal({ busy: false });
    }
  };

  const steer = async (input: {
    readonly text: string;
    readonly job?: string;
    readonly attachments?: readonly DemosAttachment[];
    readonly includeLocalPluginContext?: boolean;
  }): Promise<ActionOutcome<{ readonly sent: boolean; readonly job: string; readonly state: string }>> => {
    const snap = state.getSnapshot();
    const target = resolveTargetTask(input.job);
    if (!target) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No active task to steer." },
      };
    }

    const targetBot = snap.bots.find((b) => b.id === target.bot) ?? snap.activeBot;
    const { pluginSchemas, contextAttachments } = await collectGrantedPluginSchemasAndContext(
      targetBot.plugins,
      input.includeLocalPluginContext === true,
    );
    const allAttachments: readonly DemosAttachment[] = [...(input.attachments ?? []), ...contextAttachments].slice(0, 20);
    const trimmedSoul = targetBot.prompt.trim();

    if (snap.mode === "ai" && ctx["svc.ai"] !== undefined) {
      const aiOutcome = await runPersonalAiTurn({
        ask: input.text,
        targetBot,
        botId: target.bot,
        owner: target.owner,
        scope: target.scope,
        role: target.role,
        allAttachments,
        includeLocalContext: input.includeLocalPluginContext === true,
        existingJob: target,
      });
      if (!aiOutcome.ok) return aiOutcome;
      return { ok: true, data: { sent: true, job: aiOutcome.data.job, state: aiOutcome.data.state } };
    }

    const agent = ctx["svc.agent"];
    if (!agent) {
      return {
        ok: false,
        error: { code: "offline", retryable: true, messageKey: "Cloud Agent service is not connected." },
      };
    }

    updateLocal({ busy: true, clearError: true });
    try {
      const res = await agent.call("say", {
        job: target.job,
        text: input.text,
        ...(trimmedSoul !== "" ? { soul: trimmedSoul } : {}),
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
      });
      if (!disposed) {
        const lastSeq = lastPositiveSeq(target.events);
        const now = ctx.clock.now();
        const isMidRun = target.state === "running" || target.state === "queued";
        const optimisticEvent: DemosEventItem = {
          seq: -now,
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
            ...target,
            state: res.state,
            events: [...target.events, optimisticEvent],
            updatedAt: now,
          },
          true,
        );
        void watch(target.job, lastSeq);
      }
      return { ok: true, data: { sent: true, job: target.job, state: res.state } };
    } catch (err) {
      const msg = errorMessage(err);
      if (!disposed) updateLocal({ error: msg });
      return { ok: false, error: { code: "external_failed", retryable: true, messageKey: msg } };
    } finally {
      if (!disposed) updateLocal({ busy: false });
    }
  };

  const checkpoints = async (
    jobId?: string,
  ): Promise<ActionOutcome<{ readonly job?: string; readonly checkpoints: readonly DemosCheckpoint[] }>> => {
    const cur = localState.getSnapshot();
    const targetId = jobId ?? cur.activeJobId;
    if (targetId === undefined) {
      return { ok: true, data: { checkpoints: [] } };
    }
    const agent = ctx["svc.agent"];
    const cached = cur.byJob.get(targetId);
    if (agent) {
      try {
        const callPromise = agent.call("checkpoints", { job: targetId });
        const res = cached
          ? await (async () => {
              const raced = await raceClockPause(callPromise, ctx.clock.pause);
              return raced.ok ? raced.value : undefined;
            })()
          : await callPromise;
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
    updateLocal({ busy: true, clearError: true });
    try {
      const trimmedAsk = input.ask?.trim();
      const res = await agent.call("restore", {
        job: targetId,
        seq: input.seq,
        ...(trimmedAsk ? { ask: trimmedAsk } : {}),
      });
      const restoredSeq = Number(res.restoredSeq);
      if (!disposed) {
        updateLocal({ activeJobId: res.job });
        await openTask(res.job, false);
      }
      return { ok: true, data: { job: res.job, restoredSeq, state: res.state } };
    } catch (err) {
      const msg = errorMessage(err);
      if (!disposed) updateLocal({ error: msg });
      return { ok: false, error: { code: "external_failed", retryable: true, messageKey: msg } };
    } finally {
      if (!disposed) updateLocal({ busy: false });
    }
  };

  const branchCheckpoint = async (input: {
    readonly seq: number;
    readonly ask: string;
    readonly job?: string;
    readonly bot?: string;
  }): Promise<ActionOutcome<DispatchResult>> => {
    const target = resolveTargetTask(input.job);
    if (!target) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No task or checkpoint matches that identifier." },
      };
    }
    return dispatch({
      ask: input.ask,
      bot: input.bot?.trim() || target.bot,
      role: target.role,
      scope: target.scope,
      fromJob: target.job,
      fromCheckpoint: input.seq,
      continueBot: true,
    });
  };

  const { syncBotsStatus, syncBotBrain, saveMemory, deleteMemory, saveRoutine, deleteRoutine, runRoutine, handoffBot } =
    createBrainOperations({
      ctx,
      isDisposed: () => disposed,
      getMode: () => state.getSnapshot().mode,
      getLocal: () => localState.getSnapshot(),
      updateLocal,
      resolveBotAndOwner,
      openTask,
      dispatch,
    });
  syncBotsStatusRef = syncBotsStatus;
  syncBotBrainRef = syncBotBrain;

  const runAction = (input: RunPluginActionInput): Promise<ActionOutcome<RunPluginActionResult>> =>
    executeGrantedPluginAction({
      ctx,
      snap: state.getSnapshot(),
      input,
      resolveTargetTask,
      onLocalReceipt: recordLocalReceiptInState,
    });

  const adopt = async (input: {
    readonly deliverableId: string;
    readonly target?: AdoptTarget;
    readonly job?: string;
  }): Promise<ActionOutcome<AdoptResult>> => {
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
    const deliverable = task.deliverables.find((d) => d.id === input.deliverableId);
    if (!deliverable) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No deliverable matches that identifier." },
      };
    }
    return adoptDeliverable({
      store: ctx.store,
      data: ctx.data,
      city: ctx.city.source.getSnapshot(),
      now: ctx.clock.now(),
      task,
      deliverable,
      onLocalReceipt: recordLocalReceiptInState,
      ...(input.target !== undefined ? { target: input.target } : {}),
    });
  };

  const stop = async (
    jobId?: string,
  ): Promise<ActionOutcome<{ readonly stopped: boolean; readonly job: string; readonly state: string }>> => {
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
    cancelJobWatch(target.job);
    try {
      const res = await agent.call("stop", { job: target.job });
      if (!disposed) {
        await upsertTask({ ...target, state: res.state, updatedAt: ctx.clock.now() }, true);
        updateLocal({ clearError: true });
      }
      return { ok: true, data: { stopped: true, job: target.job, state: res.state } };
    } catch (err) {
      const msg = errorMessage(err);
      if (!disposed) updateLocal({ error: msg });
      return { ok: false, error: { code: "external_failed", retryable: true, messageKey: msg } };
    }
  };

  const remove = async (
    jobId: string,
    dryRun?: boolean,
  ): Promise<ActionOutcome<{ readonly removed: boolean; readonly job: string; readonly dryRun?: boolean }>> => {
    const cur = localState.getSnapshot();
    if (!cur.byJob.has(jobId)) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No cached task matches that job identifier." },
      };
    }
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
      ctx.data.write(DELETED_TASKS_STORE_TYPE, jobId, { job: jobId, deletedAt: now }).catch(() => {}),
      ...evictedDeleted.map((evictedId) => ctx.data.remove(DELETED_TASKS_STORE_TYPE, evictedId).catch(() => {})),
    ]);
    return { ok: true, data: { removed: true, job: jobId } };
  };

  const configure = async (input: {
    readonly bot?: string;
    readonly scope?: DemosScope;
    readonly role?: AgentRoleId;
    readonly webEnabled?: boolean;
    readonly clearActive?: boolean;
    readonly refresh?: boolean;
  }): Promise<
    ActionOutcome<{
      readonly activeBot: string;
      readonly scope: DemosScope;
      readonly activeRole: AgentRoleId;
      readonly webEnabled: boolean;
    }>
  > => {
    const view = ctx.city.source.getSnapshot();
    const me = view.me ?? "";
    const canManageCity = me !== "" && view.holders.coordinator.includes(me);
    const snap = state.getSnapshot();

    if (input.scope === "city" && !canManageCity) {
      return {
        ok: false,
        error: {
          code: "forbidden",
          field: "scope",
          retryable: false,
          messageKey: "Only coordinators can switch to City Agents.",
          nextStep: "Use Personal scope or sign in with a coordinator account.",
        },
      };
    }

    let nextBot: DemosBot | undefined;
    let nextActiveJobId: string | undefined;
    let shouldClearActive = input.clearActive === true;

    if (input.bot !== undefined && input.bot.trim() !== "") {
      const requested = input.bot.trim();
      nextBot = snap.bots.find((b) => b.id === requested);
      if (!nextBot) {
        if (DEFAULT_CITY_BOTS.some((b) => b.id === requested) && !canManageCity) {
          return {
            ok: false,
            error: {
              code: "forbidden",
              field: "bot",
              retryable: false,
              messageKey: "Only coordinators can switch to City Agents.",
            },
          };
        }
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
        const latestForBot = snap.tasks.find((t) => t.bot === nextBot?.id);
        if (latestForBot) nextActiveJobId = latestForBot.job;
        else shouldClearActive = true;
      }
    }

    updateLocal({
      ...(input.webEnabled !== undefined ? { webEnabled: input.webEnabled } : {}),
      ...(nextBot ? { activeBotId: nextBot.id, scope: nextBot.scope, activeRole: nextBot.role } : {}),
      ...(!nextBot && input.scope !== undefined ? { scope: input.scope, clearActiveBot: true } : {}),
      ...(!nextBot && input.role !== undefined ? { activeRole: input.role } : {}),
      ...(nextActiveJobId !== undefined ? { activeJobId: nextActiveJobId, clearError: true } : {}),
      ...(shouldClearActive ? { clearActiveJob: true, clearError: true } : {}),
    });

    if (nextBot && ctx["svc.agent"] !== undefined) {
      const cur = localState.getSnapshot();
      const prevStatus = cur.botStatuses.get(nextBot.id);
      if (prevStatus && prevStatus.unread > 0) {
        const nextStatuses = new Map(cur.botStatuses);
        nextStatuses.set(nextBot.id, { ...prevStatus, unread: 0 });
        updateLocal({ botStatuses: nextStatuses });
      }
      const remoteHomeJob = await syncBotBrain(nextBot.id, true);
      if (!input.clearActive && remoteHomeJob && nextActiveJobId === undefined) {
        nextActiveJobId = remoteHomeJob;
        updateLocal({ activeJobId: remoteHomeJob });
      }
    }

    if (nextActiveJobId !== undefined && ctx["svc.agent"] !== undefined) {
      const latestDetail = localState.getSnapshot().byJob.get(nextActiveJobId);
      if (latestDetail && (latestDetail.state === "queued" || latestDetail.state === "running")) {
        if (!activeWatchers.has(latestDetail.job)) {
          void watch(latestDetail.job, lastPositiveSeq(latestDetail.events));
        }
      } else if (
        !latestDetail ||
        needsRemoteHydration(latestDetail) ||
        (latestDetail.events.length === 0 && latestDetail.deliverables.length === 0 && latestDetail.text === undefined)
      ) {
        await openTask(nextActiveJobId, false);
      }
    }

    if (input.refresh === true) {
      await refresh();
    }

    const updated = state.getSnapshot();
    return {
      ok: true,
      data: {
        activeBot: updated.activeBot.id,
        scope: updated.scope,
        activeRole: updated.activeRole,
        webEnabled: updated.webEnabled,
      },
    };
  };

  const stopServices = ctx.on?.("services/changed", (svcName) => {
    if (svcName === "agent" || svcName === "ai") {
      updateLocal({ mode: modeOf(localState.getSnapshot().agentUnconfigured) });
      if (ctx["svc.agent"]) void refresh();
    }
  });

  ctx.effect(() => {
    void ensureReady().then(() => {
      if (disposed) return;
      void listPlugins();
      if (ctx["svc.agent"]) {
        resumeCachedRunningWatches();
        void refresh();
      }
    });
    return () => {
      disposed = true;
      cancelAllWatches();
      stopServices?.();
    };
  }, "demos.lifecycle");

  const commands = demosCommands(
    {
      ensureReady,
      snapshot: () => state.getSnapshot(),
      listPlugins,
      saveBot,
      configure,
      open,
      dispatch,
      answer,
      steer,
      checkpoints,
      restore,
      branchCheckpoint,
      saveMemory,
      deleteMemory,
      saveRoutine,
      deleteRoutine,
      runRoutine,
      handoffBot,
      runAction,
      adopt,
      stop,
      remove,
    },
    () => ctx.clock.now(),
  );

  return {
    sources: { state },
    commands,
  };
}
