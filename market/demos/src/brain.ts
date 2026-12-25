import { type ActionOutcome, draftSchedule, recapDelay } from "@pol/app-kit";
import { agentAttachmentChunkBytes, agentAttachmentMaxBytes, agentAttachmentMaxCount } from "@pol/contract/svc/agent";
import { containsTelegramToken } from "@pol/contract/svc/telegram";
import { cleanPluginsList, hexId } from "./bots.ts";
import { coordinatorForbiddenOutcome, type DemosCtx, errorMessage } from "./bus.ts";
import type {
  ConnectImChannelInput,
  DisconnectImChannelInput,
  DispatchOptions,
  DispatchResult,
  SaveMemoryInput,
  SaveRoutineInput,
  ToggleImChannelInput,
} from "./commands.ts";
import type { DemosSnapshot } from "./model.ts";
import {
  type DemosBot,
  type DemosBotStatus,
  type DemosImChannel,
  type DemosMemoryItem,
  type DemosRoutineItem,
  type DemosScope,
  type DemosTaskDetail,
  isLearnedMemory,
  isPlainRecord,
  SHARED_MEMORY_BOT,
} from "./model.ts";
import {
  type CachedMemory,
  cacheMemory,
  imChannelKey,
  type MemoryCache,
  memoryScope,
  parseBotStatusItem,
  parseImChannel,
  parseMemoryItem,
  parseRoutineItem,
} from "./storage.ts";
import { type GuideInput, type GuideTurn, type ReviewInput, telegramTurn } from "./telegram.ts";

interface BrainStateSlice {
  readonly activeJobId?: string | undefined;
  readonly byJob: ReadonlyMap<string, DemosTaskDetail>;
  readonly botStatuses: ReadonlyMap<string, DemosBotStatus>;
  readonly memories: MemoryCache;
  readonly routines: ReadonlyMap<string, DemosRoutineItem>;
  readonly imChannels: ReadonlyMap<string, DemosImChannel>;
}

interface BrainPatch {
  readonly busy?: boolean;
  readonly activeBotId?: string;
  readonly activeJobId?: string;
  readonly scope?: DemosScope;
  readonly botStatuses?: ReadonlyMap<string, DemosBotStatus>;
  readonly memories?: MemoryCache;
  readonly routines?: ReadonlyMap<string, DemosRoutineItem>;
  readonly imChannels?: ReadonlyMap<string, DemosImChannel>;
  readonly managedTelegramBotUsername?: string;
  readonly clearManagedTelegramBotUsername?: boolean;
  readonly maxAttachmentBytes?: number;
  readonly maxAttachmentChunkBytes?: number;
  readonly maxAttachments?: number;
  readonly error?: string;
  readonly clearError?: boolean;
}

function redactBotToken(message: string): string {
  return message.replace(/\b(?:bot)?\d{5,}:[A-Za-z0-9_-]{20,}\b/g, "[redacted]");
}

export function createBrainOperations(deps: {
  readonly ctx: DemosCtx;
  readonly isDisposed: () => boolean;
  readonly session: () => number;
  readonly plugins: (bot: DemosBot) => readonly string[];
  readonly getLocal: () => BrainStateSlice;
  readonly selectionRevision: () => number;
  readonly updateLocal: (patch: BrainPatch) => void;
  readonly resolveScopeOwner: () => { readonly ok: true; readonly owner: string; readonly scope: DemosScope } | { readonly ok: false };
  readonly resolveCityOwner: () =>
    | { readonly ok: true; readonly cityDid: string; readonly canManageCity: boolean }
    | { readonly ok: false };
  readonly resolveBotAndOwner: (
    requestedBotId?: string,
  ) =>
    | { readonly ok: true; readonly bot: DemosBot; readonly owner: string; readonly scope: "self" }
    | { readonly ok: false; readonly outcome: ActionOutcome<never> };
  readonly openTask: (jobId: string, activate: boolean) => Promise<DemosTaskDetail | undefined>;
  readonly dispatch: (options: DispatchOptions) => Promise<ActionOutcome<DispatchResult>>;
}) {
  const { ctx, isDisposed, getLocal, updateLocal, resolveScopeOwner, resolveCityOwner, resolveBotAndOwner, openTask, dispatch } = deps;

  const memoryReads = new Map<string, symbol>();

  const commitMemories = (scope: string, next: Map<string, CachedMemory>): Promise<void> => {
    memoryReads.delete(scope);
    const previous = getLocal().memories.get(scope);
    const changed = [...next.values()].filter((entry) => previous?.get(entry.item.id) !== entry);
    if (previous?.size === next.size && !changed.length) return Promise.resolve();
    updateLocal({ memories: new Map(getLocal().memories).set(scope, next) });
    return Promise.resolve();
  };

  const resolveMemoryTarget = (
    requestedBotId?: string,
  ):
    | { readonly ok: true; readonly bot: string; readonly owner: string }
    | { readonly ok: false; readonly outcome: ActionOutcome<never> } => {
    if (requestedBotId?.trim() === SHARED_MEMORY_BOT) {
      const active = resolveScopeOwner();
      if (!active.ok) return { ok: false, outcome: coordinatorForbiddenOutcome() };
      return { ok: true, bot: SHARED_MEMORY_BOT, owner: active.owner };
    }
    const resolved = resolveBotAndOwner(requestedBotId);
    if (!resolved.ok) return resolved;
    return { ok: true, bot: resolved.bot.id, owner: resolved.owner };
  };

  const syncMemories = async (bot: string): Promise<void> => {
    const agent = ctx["svc.agent"];
    const resolved = resolveMemoryTarget(bot);
    if (!agent || isDisposed() || !resolved.ok) return;
    const { owner, bot: targetBot } = resolved;
    const scope = memoryScope(owner, targetBot);
    const session = deps.session();
    const read = Symbol();
    memoryReads.set(scope, read);
    const response = await agent.call("memory-list", { bot: targetBot, owner, notesOnly: true }).catch(() => undefined);
    if (isDisposed() || session !== deps.session() || memoryReads.get(scope) !== read) return;
    memoryReads.delete(scope);
    const current = resolveMemoryTarget(targetBot);
    if (!current.ok || current.owner !== owner || !Array.isArray(response?.memories)) return;
    const previous = getLocal().memories.get(scope);
    const next = new Map<string, CachedMemory>();
    for (const raw of response.memories) {
      const item = parseMemoryItem(raw);
      if (!item || item.bot !== targetBot) return;
      const saved = previous?.get(item.id);
      const unchanged =
        saved &&
        !saved.localOnly &&
        saved.key !== item.id &&
        saved.item.updatedAt === item.updatedAt &&
        saved.item.kind === item.kind &&
        saved.item.origin === item.origin &&
        saved.item.topic === item.topic &&
        saved.item.text === item.text;
      next.set(item.id, unchanged ? saved : cacheMemory(scope, item));
    }
    if (previous) {
      for (const [id, entry] of previous) {
        if (entry.localOnly && !next.has(id)) next.set(id, entry.key === id ? cacheMemory(scope, entry.item, true) : entry);
      }
    }
    await commitMemories(scope, next);
  };

  const syncBotsStatus = async (): Promise<void> => {
    const agent = ctx["svc.agent"];
    if (!agent || isDisposed()) return;
    const session = deps.session();
    const active = resolveScopeOwner();
    if (!active.ok) return;
    try {
      const res = await agent.call("bots-status", { owner: active.owner }).catch(() => ({ bots: [] }));
      if (isDisposed() || session !== deps.session()) return;
      const nextStatuses = new Map(getLocal().botStatuses);
      if (isPlainRecord(res) && Array.isArray(res.bots)) {
        for (const row of res.bots) {
          const parsed = parseBotStatusItem(row);
          if (parsed && parsed.owner === active.owner) {
            const owner = active.owner;
            nextStatuses.set(memoryScope(owner, parsed.bot), { ...parsed, owner });
          }
        }
      }
      updateLocal({ botStatuses: nextStatuses });
    } catch {
      return;
    }
  };

  const syncBotHome = async (botId: string, markRead = false, current: () => boolean = () => true): Promise<string | undefined> => {
    const session = deps.session();
    const agent = ctx["svc.agent"];
    if (!agent || isDisposed()) return undefined;
    const resolved = resolveBotAndOwner(botId);
    if (!resolved.ok) return undefined;
    try {
      const homeRes = await agent
        .call("bot-home", { bot: botId, owner: resolved.owner, ...(markRead ? { markRead: true } : {}) })
        .catch(() => undefined);
      if (isDisposed() || session !== deps.session() || !current()) return undefined;
      let homeJobId: string | undefined;

      if (isPlainRecord(homeRes) && homeRes.owner === resolved.owner && homeRes.bot === botId) {
        const homeMaxBytes =
          typeof homeRes.maxAttachmentBytes === "number" || typeof homeRes.maxAttachmentBytes === "bigint"
            ? agentAttachmentMaxBytes({ maxAttachmentBytes: Number(homeRes.maxAttachmentBytes) })
            : undefined;
        const homeMaxChunkBytes =
          typeof homeRes.maxAttachmentChunkBytes === "number" || typeof homeRes.maxAttachmentChunkBytes === "bigint"
            ? agentAttachmentChunkBytes({ maxAttachmentChunkBytes: Number(homeRes.maxAttachmentChunkBytes) })
            : undefined;
        const homeMaxCount =
          typeof homeRes.maxAttachments === "number" || typeof homeRes.maxAttachments === "bigint"
            ? agentAttachmentMaxCount({ maxAttachments: Number(homeRes.maxAttachments) })
            : undefined;
        const parsedHome = parseBotStatusItem(homeRes);
        if (parsedHome) {
          const statusKey = memoryScope(resolved.owner, botId);
          const prevStatus = getLocal().botStatuses.get(statusKey);
          const keepSummary =
            parsedHome.lastSummary === undefined &&
            prevStatus?.lastSummary !== undefined &&
            (!parsedHome.job || !prevStatus.job || prevStatus.job === parsedHome.job);
          const nextStatuses = new Map(getLocal().botStatuses);
          nextStatuses.set(statusKey, {
            ...parsedHome,
            ...(keepSummary && prevStatus.lastSummary ? { lastSummary: prevStatus.lastSummary } : {}),
            owner: parsedHome.owner || resolved.owner,
            ...(markRead ? { unread: 0 } : {}),
          });
          updateLocal({
            botStatuses: nextStatuses,
            ...(homeMaxBytes !== undefined ? { maxAttachmentBytes: homeMaxBytes } : {}),
            ...(homeMaxChunkBytes !== undefined ? { maxAttachmentChunkBytes: homeMaxChunkBytes } : {}),
            ...(homeMaxCount !== undefined ? { maxAttachments: homeMaxCount } : {}),
          });
        } else if (homeMaxBytes !== undefined || homeMaxChunkBytes !== undefined || homeMaxCount !== undefined) {
          updateLocal({
            ...(homeMaxBytes !== undefined ? { maxAttachmentBytes: homeMaxBytes } : {}),
            ...(homeMaxChunkBytes !== undefined ? { maxAttachmentChunkBytes: homeMaxChunkBytes } : {}),
            ...(homeMaxCount !== undefined ? { maxAttachments: homeMaxCount } : {}),
          });
        }
        if (typeof homeRes.job === "string" && homeRes.job.trim()) {
          homeJobId = homeRes.job.trim();
        }
      }
      return homeJobId;
    } catch {
      return undefined;
    }
  };

  const syncBotRoutines = async (botId: string, current: () => boolean = () => true): Promise<void> => {
    const session = deps.session();
    const agent = ctx["svc.agent"];
    if (!agent || isDisposed()) return;
    const resolved = resolveBotAndOwner(botId);
    if (!resolved.ok) return;
    try {
      const routRes = await agent.call("routine-list", { bot: botId, owner: resolved.owner }).catch(() => undefined);
      if (isDisposed() || session !== deps.session() || !current()) return;
      if (isPlainRecord(routRes) && Array.isArray(routRes.routines)) {
        const nextRoutines = new Map(getLocal().routines);
        for (const [id, r] of nextRoutines) {
          if (r.bot === botId && r.owner === resolved.owner) {
            nextRoutines.delete(id);
          }
        }
        for (const rawRout of routRes.routines) {
          const parsed = parseRoutineItem(rawRout);
          if (parsed && parsed.owner === resolved.owner && parsed.bot === botId && recapDelay(parsed.schedule) === undefined) {
            nextRoutines.set(parsed.id, parsed);
          }
        }
        updateLocal({ routines: nextRoutines });
      }
    } catch {
      return;
    }
  };

  const syncBotExtras = async (botId: string, current: () => boolean = () => true): Promise<void> => {
    if (!ctx["svc.agent"] || isDisposed()) return;
    await Promise.all([syncBotRoutines(botId, current), syncMemories(botId), syncMemories(SHARED_MEMORY_BOT)]);
  };

  const syncBotBrain = async (botId: string, markRead = false, current: () => boolean = () => true): Promise<string | undefined> => {
    const [homeJobId] = await Promise.all([syncBotHome(botId, markRead, current), syncBotExtras(botId, current)]);
    return homeJobId;
  };

  const saveMemory = async (input: SaveMemoryInput): Promise<ActionOutcome<{ readonly memory: DemosMemoryItem }>> => {
    const resolved = resolveMemoryTarget(input.bot);
    if (!resolved.ok) return resolved.outcome;
    const session = deps.session();
    const bot = resolved.bot;
    const scope = memoryScope(resolved.owner, bot);
    const learned = isLearnedMemory(input.id);
    const article = !learned && input.kind === "article";
    const topic = article ? "Article opening" : input.topic?.trim() || "General";
    const agent = ctx["svc.agent"];
    const previousScope = getLocal().memories.get(scope);
    const tempId = !learned && !article ? input.id?.trim() || `mem_${hexId(ctx.random.bytes(5))}` : undefined;
    let item: DemosMemoryItem;

    if (agent) {
      if (tempId) {
        const optimisticItem: DemosMemoryItem = {
          id: tempId,
          bot,
          topic,
          ...(input.kind && { kind: input.kind }),
          origin: "owner",
          text: input.text,
          updatedAt: ctx.clock.now(),
        };
        const optimisticMap = new Map(previousScope);
        optimisticMap.set(tempId, cacheMemory(scope, optimisticItem, false));
        await commitMemories(scope, optimisticMap);
      }
      try {
        const res = await agent.call("memory-save", {
          ...(!learned && { topic, ...(input.kind && { kind: input.kind }) }),
          bot,
          owner: resolved.owner,
          ...(input.id !== undefined ? { id: input.id.trim() } : {}),
          text: input.text,
        });
        const parsed = parseMemoryItem(isPlainRecord(res) ? res.memory : undefined);
        if (
          !parsed ||
          parsed.bot !== bot ||
          (input.kind && input.kind !== "general" && parsed.kind !== input.kind) ||
          (learned && (parsed.id !== input.id?.trim() || (parsed.kind !== "profile" && parsed.kind !== "project"))) ||
          ((article || learned) && (parsed.origin !== "owner" || parsed.text !== input.text))
        )
          throw new Error("Couldn’t save memory. Try again.");
        item = parsed;
      } catch (err) {
        if (tempId && session === deps.session()) {
          const rollback = new Map(getLocal().memories.get(scope));
          const priorEntry = previousScope?.get(tempId);
          if (priorEntry) rollback.set(tempId, priorEntry);
          else rollback.delete(tempId);
          await commitMemories(scope, rollback);
        }
        return { ok: false, error: { code: "external_failed", retryable: true, messageKey: errorMessage(err) } };
      }
    } else {
      if (learned)
        return { ok: false, error: { code: "external_failed", retryable: true, messageKey: "Couldn’t save memory. Try again." } };
      const previous = previousScope?.get(input.id?.trim() ?? "")?.item;
      if (article || previous?.kind === "article") {
        return { ok: false, error: { code: "external_failed", retryable: true, messageKey: "Connect to change the article opening." } };
      }
      const id = tempId ?? (input.id?.trim() || `mem_${hexId(ctx.random.bytes(5))}`);
      item = {
        id,
        bot,
        topic,
        ...(input.kind && { kind: input.kind }),
        text: input.text,
        updatedAt: ctx.clock.now(),
      };
    }
    if (session !== deps.session()) return coordinatorForbiddenOutcome();
    const next = new Map(getLocal().memories.get(scope));
    if (tempId && tempId !== item.id) next.delete(tempId);
    if (article) {
      for (const [id, entry] of next) {
        if (entry.item.kind === "article" && entry.item.origin === "owner") next.delete(id);
      }
    }
    next.set(item.id, cacheMemory(scope, item, !agent));
    await commitMemories(scope, next);
    return { ok: true, data: { memory: item } };
  };

  const deleteMemory = async (input: {
    readonly id: string;
    readonly bot?: string;
    readonly dryRun?: boolean;
  }): Promise<ActionOutcome<{ readonly deleted: boolean; readonly id: string; readonly dryRun?: boolean }>> => {
    const resolved = resolveMemoryTarget(input.bot);
    if (!resolved.ok) return resolved.outcome;
    if (input.dryRun === true) {
      return { ok: true, data: { deleted: false, id: input.id, dryRun: true } };
    }
    const agent = ctx["svc.agent"];
    const scope = memoryScope(resolved.owner, resolved.bot);
    const session = deps.session();
    const previousEntry = getLocal().memories.get(scope)?.get(input.id);
    if (!agent && previousEntry?.item.kind === "article") {
      return { ok: false, error: { code: "external_failed", retryable: true, messageKey: "Connect to change the article opening." } };
    }
    const learned = isLearnedMemory(input.id);
    const optimisticRemoved = Boolean(agent && !learned && previousEntry);
    if (optimisticRemoved) {
      const optimisticMap = new Map(getLocal().memories.get(scope));
      optimisticMap.delete(input.id);
      await commitMemories(scope, optimisticMap);
    }
    let remoteDeleted = false;
    if (agent) {
      try {
        const res = await agent.call("memory-delete", {
          bot: resolved.bot,
          owner: resolved.owner,
          id: input.id,
        });
        remoteDeleted = isPlainRecord(res) && res.deleted === true;
      } catch (err) {
        if (optimisticRemoved && previousEntry && session === deps.session()) {
          const rollback = new Map(getLocal().memories.get(scope));
          if (!rollback.has(input.id)) {
            rollback.set(input.id, previousEntry);
            await commitMemories(scope, rollback);
          }
        }
        return { ok: false, error: { code: "external_failed", retryable: true, messageKey: errorMessage(err) } };
      }
    }
    if (session !== deps.session()) return coordinatorForbiddenOutcome();
    const next = new Map(getLocal().memories.get(scope));
    if (learned && !remoteDeleted) {
      return { ok: false, error: { code: "external_failed", retryable: true, messageKey: "Couldn’t remove memory. Try again." } };
    }
    const localExisted = optimisticRemoved || next.delete(input.id);
    await commitMemories(scope, next);
    return { ok: true, data: { deleted: remoteDeleted || localExisted, id: input.id } };
  };

  const saveRoutine = async (input: SaveRoutineInput): Promise<ActionOutcome<{ readonly routine: DemosRoutineItem }>> => {
    const resolved = resolveBotAndOwner(input.bot);
    if (!resolved.ok) return resolved.outcome;
    const session = deps.session();
    const allowed = deps.plugins(resolved.bot);
    const plugins = input.plugins ? cleanPluginsList(input.plugins).filter((p) => allowed.includes(p)) : [...allowed];
    const curRoutines = getLocal().routines;
    const existing = input.id !== undefined ? curRoutines.get(input.id) : undefined;
    const schedule = input.schedule?.trim() || existing?.schedule;
    const eventType = input.eventType?.trim() || (input.schedule ? undefined : existing?.eventType);
    if (draftSchedule(schedule)) {
      if (!ctx["svc.agent"])
        return { ok: false, error: { code: "offline", retryable: true, messageKey: "Connect to save automatic drafts." } };
      if (input.enabled !== false && (!plugins.includes("archive") || !plugins.includes("post")))
        return { ok: false, error: { code: "forbidden", retryable: false, messageKey: "Connect Archive and Post first." } };
    }
    if (recapDelay(schedule) !== undefined || (!schedule && !eventType)) {
      return {
        ok: false,
        error: {
          code: "invalid",
          retryable: false,
          messageKey: "Enter a routine name, prompt, and trigger.",
        },
      };
    }

    const now = ctx.clock.now();
    const tempId = input.id?.trim() || `rt_${hexId(ctx.random.bytes(5))}`;
    const localRout: DemosRoutineItem = {
      id: tempId,
      bot: resolved.bot.id,
      owner: resolved.owner,
      role: resolved.bot.role,
      name: input.name,
      prompt: input.prompt,
      enabled: input.enabled ?? existing?.enabled ?? true,
      triggerKind: eventType ? "event" : "schedule",
      ...(schedule && !eventType ? { schedule } : {}),
      ...(input.timezone ? { timezone: input.timezone } : existing?.timezone ? { timezone: existing.timezone } : {}),
      ...(eventType ? { eventType } : {}),
      plugins,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    const agent = ctx["svc.agent"];
    if (agent) {
      const optimisticNext = new Map(getLocal().routines);
      optimisticNext.set(tempId, localRout);
      updateLocal({ routines: optimisticNext });
      const rollbackRoutine = () => {
        if (session !== deps.session()) return;
        const rollback = new Map(getLocal().routines);
        if (existing) rollback.set(tempId, existing);
        else rollback.delete(tempId);
        updateLocal({ routines: rollback });
      };
      try {
        const res = await agent.call("routine-save", {
          ...(input.id !== undefined ? { id: input.id } : {}),
          bot: resolved.bot.id,
          owner: resolved.owner,
          role: resolved.bot.role,
          name: input.name,
          prompt: input.prompt,
          ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
          ...(eventType ? { eventType } : schedule ? { schedule } : {}),
          ...(input.timezone ? { timezone: input.timezone } : {}),
          plugins,
        });
        const parsed = parseRoutineItem(isPlainRecord(res) ? res.routine : undefined);
        if (session !== deps.session() || !parsed || parsed.owner !== resolved.owner || parsed.bot !== resolved.bot.id) {
          rollbackRoutine();
          return coordinatorForbiddenOutcome();
        }
        const next = new Map(getLocal().routines);
        if (tempId !== parsed.id) next.delete(tempId);
        next.set(parsed.id, parsed);
        updateLocal({ routines: next });
        return { ok: true, data: { routine: parsed } };
      } catch (err) {
        rollbackRoutine();
        return { ok: false, error: { code: "external_failed", retryable: true, messageKey: errorMessage(err) } };
      }
    }

    const next = new Map(getLocal().routines);
    next.set(localRout.id, localRout);
    updateLocal({ routines: next });
    return { ok: true, data: { routine: localRout } };
  };

  const deleteRoutine = async (input: {
    readonly id: string;
    readonly bot?: string;
    readonly dryRun?: boolean;
  }): Promise<ActionOutcome<{ readonly deleted: boolean; readonly id: string; readonly dryRun?: boolean }>> => {
    const session = deps.session();
    const existing = getLocal().routines.get(input.id);
    const resolved = resolveBotAndOwner(input.bot ?? existing?.bot);
    if (!resolved.ok) return resolved.outcome;
    if (input.dryRun === true) {
      return { ok: true, data: { deleted: false, id: input.id, dryRun: true } };
    }
    const agent = ctx["svc.agent"];
    if (existing) {
      const optimisticNext = new Map(getLocal().routines);
      optimisticNext.delete(input.id);
      updateLocal({ routines: optimisticNext });
    }
    let remoteDeleted = false;
    if (agent) {
      try {
        const res = await agent.call("routine-delete", {
          id: input.id,
          owner: resolved.owner,
        });
        remoteDeleted = isPlainRecord(res) && res.deleted === true;
      } catch (err) {
        if (existing && session === deps.session()) {
          const rollback = new Map(getLocal().routines);
          if (!rollback.has(input.id)) {
            rollback.set(input.id, existing);
            updateLocal({ routines: rollback });
          }
        }
        return { ok: false, error: { code: "external_failed", retryable: true, messageKey: errorMessage(err) } };
      }
    }
    if (session !== deps.session()) return coordinatorForbiddenOutcome();
    const next = new Map(getLocal().routines);
    const localExisted = Boolean(existing) || next.delete(input.id);
    updateLocal({ routines: next });
    return { ok: true, data: { deleted: remoteDeleted || localExisted, id: input.id } };
  };

  const runRoutine = async (input: {
    readonly id: string;
    readonly bot?: string;
  }): Promise<ActionOutcome<{ readonly state: string; readonly job?: string; readonly skipped?: boolean; readonly reason?: string }>> => {
    const existing = getLocal().routines.get(input.id);
    const resolved = resolveBotAndOwner(input.bot ?? existing?.bot);
    if (!resolved.ok) return resolved.outcome;

    const agent = ctx["svc.agent"];
    if (!agent && draftSchedule(existing?.schedule))
      return { ok: false, error: { code: "offline", retryable: true, messageKey: "Connect to preview event drafts." } };
    if (agent) {
      const revision = deps.selectionRevision();
      updateLocal({ busy: true, clearError: true });
      try {
        const res = await agent.call("routine-run", {
          id: input.id,
          owner: resolved.owner,
        });
        const job = typeof res.job === "string" && res.job.trim() ? res.job.trim() : undefined;
        if (!isDisposed() && job) {
          if (revision === deps.selectionRevision() && resolveBotAndOwner(resolved.bot.id).ok) {
            updateLocal({ activeJobId: job, activeBotId: resolved.bot.id, scope: resolved.scope });
          }
          await openTask(job, false);
        }
        return {
          ok: true,
          data: {
            state: res.state,
            ...(job ? { job } : {}),
            ...(res.skipped !== undefined ? { skipped: res.skipped } : {}),
            ...(res.reason !== undefined ? { reason: res.reason } : {}),
          },
        };
      } catch (err) {
        const msg = errorMessage(err);
        if (!isDisposed() && revision === deps.selectionRevision()) updateLocal({ error: msg });
        return { ok: false, error: { code: "external_failed", retryable: true, messageKey: msg } };
      } finally {
        if (!isDisposed()) updateLocal({ busy: false });
      }
    }

    if (!existing) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No routine matches that identifier." },
      };
    }

    const dispatched = await dispatch({
      ask: existing.prompt,
      bot: existing.bot,
      scope: resolved.scope,
    });
    if (!dispatched.ok) return dispatched;
    return { ok: true, data: { state: dispatched.data.state, job: dispatched.data.job } };
  };

  const resolveImTarget = (
    requestedBotId?: string,
    scope?: DemosScope,
  ):
    | { readonly ok: true; readonly bot: string; readonly owner: string; readonly scope: DemosScope }
    | { readonly ok: false; readonly outcome: ActionOutcome<never> } => {
    const trimmedBot = requestedBotId?.trim();
    if (scope === "city" || (scope === undefined && trimmedBot === "city")) {
      const city = resolveCityOwner();
      if (!city.ok || !city.canManageCity || !city.cityDid) {
        return { ok: false, outcome: coordinatorForbiddenOutcome("Only coordinators can manage city channels.") };
      }
      return { ok: true, bot: "city", owner: city.cityDid, scope: "city" };
    }
    const resolved = resolveBotAndOwner(trimmedBot);
    if (!resolved.ok) return resolved;
    return { ok: true, bot: resolved.bot.id, owner: resolved.owner, scope: "self" };
  };

  const syncImChannels = async (filter?: { readonly bot?: string; readonly scope?: DemosScope }): Promise<void> => {
    const agent = ctx["svc.agent"];
    if (!agent || isDisposed()) return;
    const session = deps.session();
    const active = resolveScopeOwner();
    if (!active.ok) return;
    const city = resolveCityOwner();
    const botFilter = filter?.bot?.trim() || undefined;
    const targets: Array<{ readonly owner: string; readonly bot?: string }> = [];
    if (filter?.scope !== "city") {
      targets.push({ owner: active.owner, ...(botFilter ? { bot: botFilter } : {}) });
    }
    if (filter?.scope !== "self" && city.ok && city.canManageCity && city.cityDid && city.cityDid !== active.owner) {
      targets.push({ owner: city.cityDid, ...(filter?.scope === "city" && botFilter ? { bot: botFilter } : {}) });
    }
    if (targets.length === 0) return;

    const responses = await Promise.all(
      targets.map((target) =>
        agent.call("im-list", { owner: target.owner, ...(target.bot ? { bot: target.bot } : {}) }).catch(() => undefined),
      ),
    );
    if (isDisposed() || session !== deps.session()) return;

    const next = new Map(getLocal().imChannels);
    let anyValid = false;
    let managedUsername: string | undefined;

    for (let i = 0; i < targets.length; i++) {
      const target = targets[i];
      const res = responses[i];
      if (!target || !isPlainRecord(res) || !Array.isArray(res.channels)) continue;
      anyValid = true;
      if (typeof res.managedTelegramBotUsername === "string" && res.managedTelegramBotUsername.trim()) {
        managedUsername = res.managedTelegramBotUsername.trim().replace(/^@+/, "");
      }
      for (const [key, existing] of next) {
        if (existing.owner === target.owner && (!target.bot || existing.bot === target.bot)) {
          next.delete(key);
        }
      }
      for (const raw of res.channels) {
        const parsed = parseImChannel(raw);
        if (parsed && parsed.owner === target.owner && (!target.bot || parsed.bot === target.bot)) {
          next.set(imChannelKey(parsed.owner, parsed.bot, parsed.platform), parsed);
        }
      }
    }

    if (anyValid) {
      updateLocal({
        imChannels: next,
        ...(managedUsername ? { managedTelegramBotUsername: managedUsername } : { clearManagedTelegramBotUsername: true }),
      });
    }
  };

  const connectionFailure = (): ActionOutcome<never> => ({
    ok: false,
    error: { code: "external_failed", retryable: true, messageKey: "Couldn’t refresh Telegram. Open Connect Apps and try again." },
  });
  const guideChannel = async (input: GuideInput, snapshot: DemosSnapshot): Promise<ActionOutcome<GuideTurn>> => {
    const target = resolveImTarget(input.bot);
    if (!target.ok) return target.outcome;
    const agent = ctx["svc.agent"];
    if (!agent || containsTelegramToken(JSON.stringify(input))) return connectionFailure();
    const session = deps.session();
    const bots = snapshot.bots.filter((b) => b.scope === "self").map(({ id, name }) => ({ id, name }));
    try {
      const card = await ctx.commandBus?.invoke("card", "get", { person: snapshot.me, limit: 1 }).catch(() => undefined);
      const handle =
        card?.ok && isPlainRecord(card.data) && card.data.did === snapshot.me && typeof card.data.handle === "string"
          ? card.data.handle
          : "";
      if (isDisposed() || session !== deps.session()) return coordinatorForbiddenOutcome();
      const res = await agent.call("im-guide", {
        ...input,
        bot: target.bot,
        bots,
        handle,
        main: snapshot.mainBot || "demos",
        occupied: [...(input.occupied ?? [])],
      });
      if (isDisposed() || session !== deps.session()) return coordinatorForbiddenOutcome();
      if (!telegramTurn.is(res) || res.bot !== target.bot) return connectionFailure();
      return { ok: true, data: res };
    } catch {
      return connectionFailure();
    }
  };

  const confirmChannel = async (input: ReviewInput): Promise<ActionOutcome<{ status: string }>> => {
    const target = resolveImTarget(input.bot);
    if (!target.ok) return target.outcome;
    const agent = ctx["svc.agent"];
    if (!agent || containsTelegramToken(JSON.stringify(input))) return connectionFailure();
    const session = deps.session();
    try {
      const res = await agent.call("im-confirm", { ...input, bot: target.bot, routedBots: [...(input.routedBots ?? [])] });
      if (isDisposed() || session !== deps.session()) return coordinatorForbiddenOutcome();
      if (!isPlainRecord(res) || typeof res.status !== "string") return connectionFailure();
      await syncImChannels({ scope: target.scope });
      if (isDisposed() || session !== deps.session()) return coordinatorForbiddenOutcome();
      return { ok: true, data: { status: res.status } };
    } catch {
      return connectionFailure();
    }
  };

  const connectChannel = async (input: ConnectImChannelInput): Promise<ActionOutcome<{ readonly channel: DemosImChannel }>> => {
    const target = resolveImTarget(input.bot, input.scope);
    if (!target.ok) return target.outcome;
    const agent = ctx["svc.agent"];
    if (!agent) {
      return {
        ok: false,
        error: { code: "offline", retryable: true, messageKey: "Cloud Agent service is not connected." },
      };
    }
    const mode = input.mode ?? "token";
    const token = input.token?.trim() ?? "";
    if (mode === "token" && !token) {
      return {
        ok: false,
        error: { code: "invalid", field: "token", retryable: false, messageKey: "Enter a valid Telegram bot token." },
      };
    }
    const session = deps.session();
    try {
      const res = await agent.call("im-connect", {
        platform: input.platform,
        bot: target.bot,
        owner: target.owner,
        ...(mode === "token" ? { token } : { mode }),
        ...(input.username ? { username: input.username } : {}),
        ...(input.botLabel?.trim() ? { botLabel: input.botLabel.trim() } : {}),
      });
      if (isDisposed() || session !== deps.session()) return coordinatorForbiddenOutcome();
      const parsed = parseImChannel(isPlainRecord(res) ? res.channel : undefined);
      if (!parsed || parsed.owner !== target.owner || parsed.bot !== target.bot || parsed.platform !== input.platform) {
        return {
          ok: false,
          error: { code: "external_failed", retryable: true, messageKey: "Couldn’t connect Telegram. Try again." },
        };
      }
      const next = new Map(getLocal().imChannels);
      next.set(imChannelKey(parsed.owner, parsed.bot, parsed.platform), parsed);
      updateLocal({ imChannels: next });
      return { ok: true, data: { channel: parsed } };
    } catch (err) {
      const msg = redactBotToken(errorMessage(err)).trim();
      return {
        ok: false,
        error: {
          code: "external_failed",
          retryable: true,
          messageKey: msg || "Couldn’t connect Telegram. Try again.",
        },
      };
    }
  };

  const toggleChannel = async (input: ToggleImChannelInput): Promise<ActionOutcome<{ readonly channel: DemosImChannel }>> => {
    const target = resolveImTarget(input.bot, input.scope);
    if (!target.ok) return target.outcome;
    const agent = ctx["svc.agent"];
    if (!agent) {
      return {
        ok: false,
        error: { code: "offline", retryable: true, messageKey: "Cloud Agent service is not connected." },
      };
    }
    const session = deps.session();
    try {
      const res = await agent.call("im-toggle", {
        platform: input.platform,
        bot: target.bot,
        owner: target.owner,
        enabled: input.enabled,
      });
      if (isDisposed() || session !== deps.session()) return coordinatorForbiddenOutcome();
      const parsed = parseImChannel(isPlainRecord(res) ? res.channel : undefined);
      if (!parsed || parsed.owner !== target.owner || parsed.bot !== target.bot || parsed.platform !== input.platform) {
        return {
          ok: false,
          error: { code: "external_failed", retryable: true, messageKey: "Couldn’t update channel. Try again." },
        };
      }
      const next = new Map(getLocal().imChannels);
      next.set(imChannelKey(parsed.owner, parsed.bot, parsed.platform), parsed);
      updateLocal({ imChannels: next });
      return { ok: true, data: { channel: parsed } };
    } catch (err) {
      const msg = redactBotToken(errorMessage(err)).trim();
      return {
        ok: false,
        error: {
          code: "external_failed",
          retryable: true,
          messageKey: msg || "Couldn’t update channel. Try again.",
        },
      };
    }
  };

  const disconnectChannel = async (
    input: DisconnectImChannelInput,
  ): Promise<ActionOutcome<{ readonly disconnected: boolean; readonly dryRun?: boolean }>> => {
    const target = resolveImTarget(input.bot, input.scope);
    if (!target.ok) return target.outcome;
    if (input.dryRun === true) {
      return { ok: true, data: { disconnected: false, dryRun: true } };
    }
    const agent = ctx["svc.agent"];
    if (!agent) {
      return {
        ok: false,
        error: { code: "offline", retryable: true, messageKey: "Cloud Agent service is not connected." },
      };
    }
    const session = deps.session();
    try {
      const res = await agent.call("im-disconnect", {
        platform: input.platform,
        bot: target.bot,
        owner: target.owner,
      });
      if (isDisposed() || session !== deps.session()) return coordinatorForbiddenOutcome();
      const disconnected = isPlainRecord(res) && res.disconnected === true;
      const next = new Map(getLocal().imChannels);
      next.delete(imChannelKey(target.owner, target.bot, input.platform));
      updateLocal({ imChannels: next });
      return { ok: true, data: { disconnected } };
    } catch (err) {
      const msg = redactBotToken(errorMessage(err)).trim();
      return {
        ok: false,
        error: {
          code: "external_failed",
          retryable: true,
          messageKey: msg || "Couldn’t disconnect channel. Try again.",
        },
      };
    }
  };

  return {
    syncBotsStatus,
    syncBotHome,
    syncBotRoutines,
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
  };
}
