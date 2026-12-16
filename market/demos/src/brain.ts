import { type ActionOutcome, draftSchedule, hashCommandInput, recapDelay } from "@pol/app-kit";
import { cleanPluginsList, hexId } from "./bots.ts";
import { coordinatorForbiddenOutcome, type DemosCtx, errorMessage } from "./bus.ts";
import type { DispatchOptions, DispatchResult, HandoffBotOptions, SaveMemoryInput, SaveRoutineInput } from "./commands.ts";
import {
  type DemosBot,
  type DemosBotStatus,
  type DemosMemoryItem,
  type DemosRoutineItem,
  type DemosScope,
  type DemosTaskDetail,
  isLearnedMemory,
  isPlainRecord,
} from "./model.ts";
import {
  type CachedMemory,
  cacheMemory,
  MEMORIES_STORE_TYPE,
  type MemoryCache,
  memoryScope,
  parseBotStatusItem,
  parseMemoryItem,
  parseRoutineItem,
  ROUTINES_STORE_TYPE,
  serializeRoutineItem,
} from "./storage.ts";

interface BrainStateSlice {
  readonly activeJobId?: string | undefined;
  readonly byJob: ReadonlyMap<string, DemosTaskDetail>;
  readonly botStatuses: ReadonlyMap<string, DemosBotStatus>;
  readonly memories: MemoryCache;
  readonly routines: ReadonlyMap<string, DemosRoutineItem>;
}

interface BrainPatch {
  readonly busy?: boolean;
  readonly activeBotId?: string;
  readonly activeJobId?: string;
  readonly scope?: DemosScope;
  readonly botStatuses?: ReadonlyMap<string, DemosBotStatus>;
  readonly memories?: MemoryCache;
  readonly routines?: ReadonlyMap<string, DemosRoutineItem>;
  readonly error?: string;
  readonly clearError?: boolean;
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
  readonly resolveBotAndOwner: (
    requestedBotId?: string,
  ) =>
    | { readonly ok: true; readonly bot: DemosBot; readonly owner: string; readonly scope: DemosScope }
    | { readonly ok: false; readonly outcome: ActionOutcome<never> };
  readonly openTask: (jobId: string, activate: boolean) => Promise<DemosTaskDetail | undefined>;
  readonly followJob: (jobId: string) => void;
  readonly dispatch: (options: DispatchOptions) => Promise<ActionOutcome<DispatchResult>>;
}) {
  const { ctx, isDisposed, getLocal, updateLocal, resolveScopeOwner, resolveBotAndOwner, openTask, dispatch } = deps;

  const memoryReads = new Map<string, symbol>();
  let memoryWrites = Promise.resolve();
  const routineKey = (owner: string, id: string) => hashCommandInput({ cityDid: ctx.city.source.getSnapshot().did, owner, id });
  const keepRoutine = (routine: DemosRoutineItem) =>
    ctx.data
      .write(ROUTINES_STORE_TYPE, routineKey(routine.owner, routine.id), {
        ...serializeRoutineItem(routine),
        cityDid: ctx.city.source.getSnapshot().did,
      })
      .catch(() => {});

  const ownerFromScope = (scope: string): string => {
    try {
      const parsed: unknown = JSON.parse(scope);
      return Array.isArray(parsed) && typeof parsed[0] === "string" ? parsed[0] : "";
    } catch {
      return "";
    }
  };

  const commitMemories = (scope: string, next: Map<string, CachedMemory>, forgotten?: string): Promise<void> => {
    memoryReads.delete(scope);
    const previous = getLocal().memories.get(scope);
    const changed = [...next.values()].filter((entry) => previous?.get(entry.item.id) !== entry);
    if (previous?.size === next.size && !changed.length) return memoryWrites;
    const owner = ownerFromScope(scope);
    const cityDid = ctx.city.source.getSnapshot().did;
    updateLocal({ memories: new Map(getLocal().memories).set(scope, next) });
    memoryWrites = memoryWrites
      .then(async () => {
        for (const { key, item, localOnly } of changed) {
          if (isLearnedMemory(item.id)) continue;
          await ctx.data.write(MEMORIES_STORE_TYPE, key, {
            ...item,
            cityDid,
            ...(owner ? { owner } : {}),
            ...(localOnly && { localOnly }),
          });
        }
        if (previous) {
          for (const [id, entry] of previous) {
            if (isLearnedMemory(id)) continue;
            if (entry.key === id && !next.has(id) && id !== forgotten) continue;
            if (next.get(id)?.key !== entry.key) await ctx.data.remove(MEMORIES_STORE_TYPE, entry.key);
          }
        }
      })
      .catch(() => {});
    return memoryWrites;
  };

  const syncMemories = async (bot: string): Promise<void> => {
    const agent = ctx["svc.agent"];
    const resolved = resolveBotAndOwner(bot);
    if (!agent || isDisposed() || !resolved.ok) return;
    const { owner } = resolved;
    const scope = memoryScope(owner, bot);
    const session = deps.session();
    const read = Symbol();
    memoryReads.set(scope, read);
    const response = await agent.call("memory-list", { bot, owner }).catch(() => undefined);
    if (isDisposed() || session !== deps.session() || memoryReads.get(scope) !== read) return;
    memoryReads.delete(scope);
    const current = resolveBotAndOwner(bot);
    if (!current.ok || current.owner !== owner || !Array.isArray(response?.memories)) return;
    const previous = getLocal().memories.get(scope);
    const next = new Map<string, CachedMemory>();
    for (const raw of response.memories) {
      const item = parseMemoryItem(raw);
      if (!item || item.bot !== bot) return;
      const saved = previous?.get(item.id);
      const unchanged =
        saved &&
        !saved.localOnly &&
        saved.key !== item.id &&
        saved.item.updatedAt === item.updatedAt &&
        saved.item.kind === item.kind &&
        saved.item.origin === item.origin &&
        saved.item.topic === item.topic &&
        saved.item.text === item.text &&
        saved.item.tainted === item.tainted;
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

  const syncBotBrain = async (botId: string, markRead = false, current: () => boolean = () => true): Promise<string | undefined> => {
    const session = deps.session();
    const agent = ctx["svc.agent"];
    if (!agent || isDisposed()) return undefined;
    const resolved = resolveBotAndOwner(botId);
    if (!resolved.ok) return undefined;
    try {
      const [homeRes, routRes] = await Promise.all([
        agent.call("bot-home", { bot: botId, owner: resolved.owner, ...(markRead ? { markRead: true } : {}) }).catch(() => undefined),
        agent.call("routine-list", { bot: botId, owner: resolved.owner }).catch(() => undefined),
        syncMemories(botId),
      ]);
      if (isDisposed() || session !== deps.session() || !current()) return undefined;
      let homeJobId: string | undefined;

      if (isPlainRecord(homeRes) && homeRes.owner === resolved.owner && homeRes.bot === botId) {
        const parsedHome = parseBotStatusItem(homeRes);
        if (parsedHome) {
          const statusKey = memoryScope(resolved.owner, botId);
          const prevStatus = getLocal().botStatuses.get(statusKey);
          const nextStatuses = new Map(getLocal().botStatuses);
          nextStatuses.set(statusKey, {
            ...parsedHome,
            ...(prevStatus?.hasStudy ? { hasStudy: true } : {}),
            owner: parsedHome.owner || resolved.owner,
            ...(prevStatus?.tainted === true ? { tainted: true } : {}),
            ...(markRead ? { unread: 0 } : {}),
          });
          updateLocal({ botStatuses: nextStatuses });
        }
        if (typeof homeRes.job === "string" && homeRes.job.trim()) {
          homeJobId = homeRes.job.trim();
        }
      }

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
            const withOwner = parsed;
            nextRoutines.set(withOwner.id, withOwner);
            void keepRoutine(withOwner);
          }
        }
        updateLocal({ routines: nextRoutines });
      }

      return homeJobId;
    } catch {
      return undefined;
    }
  };

  const saveMemory = async (input: SaveMemoryInput): Promise<ActionOutcome<{ readonly memory: DemosMemoryItem }>> => {
    const resolved = resolveBotAndOwner(input.bot);
    if (!resolved.ok) return resolved.outcome;
    const session = deps.session();
    const bot = resolved.bot.id;
    const scope = memoryScope(resolved.owner, bot);
    const learned = isLearnedMemory(input.id);
    const article = !learned && input.kind === "article";
    const topic = article ? "Article opening" : input.topic?.trim() || "General";
    const agent = ctx["svc.agent"];
    let item: DemosMemoryItem;

    if (agent) {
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
        return { ok: false, error: { code: "external_failed", retryable: true, messageKey: errorMessage(err) } };
      }
    } else {
      if (learned)
        return { ok: false, error: { code: "external_failed", retryable: true, messageKey: "Couldn’t save memory. Try again." } };
      const previous = getLocal()
        .memories.get(scope)
        ?.get(input.id?.trim() ?? "")?.item;
      if (article || previous?.kind === "article") {
        return { ok: false, error: { code: "external_failed", retryable: true, messageKey: "Connect to change the article opening." } };
      }
      const id = input.id?.trim() || `mem_${hexId(ctx.random.bytes(5))}`;
      item = {
        id,
        bot,
        topic,
        ...(input.kind && { kind: input.kind }),
        text: input.text,
        tainted: previous?.tainted ?? false,
        updatedAt: ctx.clock.now(),
      };
    }
    if (session !== deps.session()) return coordinatorForbiddenOutcome();
    const next = new Map(getLocal().memories.get(scope));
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
    const resolved = resolveBotAndOwner(input.bot);
    if (!resolved.ok) return resolved.outcome;
    if (input.dryRun === true) {
      return { ok: true, data: { deleted: false, id: input.id, dryRun: true } };
    }
    const agent = ctx["svc.agent"];
    const scope = memoryScope(resolved.owner, resolved.bot.id);
    const session = deps.session();
    if (!agent && getLocal().memories.get(scope)?.get(input.id)?.item.kind === "article") {
      return { ok: false, error: { code: "external_failed", retryable: true, messageKey: "Connect to change the article opening." } };
    }
    let remoteDeleted = false;
    if (agent) {
      try {
        const res = await agent.call("memory-delete", {
          bot: resolved.bot.id,
          owner: resolved.owner,
          id: input.id,
        });
        remoteDeleted = isPlainRecord(res) && res.deleted === true;
      } catch (err) {
        return { ok: false, error: { code: "external_failed", retryable: true, messageKey: errorMessage(err) } };
      }
    }
    if (session !== deps.session()) return coordinatorForbiddenOutcome();
    const next = new Map(getLocal().memories.get(scope));
    if (isLearnedMemory(input.id) && !remoteDeleted) {
      return { ok: false, error: { code: "external_failed", retryable: true, messageKey: "Couldn’t remove memory. Try again." } };
    }
    const localExisted = next.delete(input.id);
    await commitMemories(scope, next, input.id);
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

    const agent = ctx["svc.agent"];
    if (agent) {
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
        if (session !== deps.session() || !parsed || parsed.owner !== resolved.owner || parsed.bot !== resolved.bot.id)
          return coordinatorForbiddenOutcome();
        const next = new Map(getLocal().routines);
        next.set(parsed.id, parsed);
        updateLocal({ routines: next });
        await keepRoutine(parsed);
        return { ok: true, data: { routine: parsed } };
      } catch (err) {
        return { ok: false, error: { code: "external_failed", retryable: true, messageKey: errorMessage(err) } };
      }
    }

    const now = ctx.clock.now();
    const localRout: DemosRoutineItem = {
      id: input.id?.trim() || `rt_${hexId(ctx.random.bytes(5))}`,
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
    const next = new Map(getLocal().routines);
    next.set(localRout.id, localRout);
    updateLocal({ routines: next });
    await keepRoutine(localRout);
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
    let remoteDeleted = false;
    if (agent) {
      try {
        const res = await agent.call("routine-delete", {
          id: input.id,
          owner: resolved.owner,
        });
        remoteDeleted = isPlainRecord(res) && res.deleted === true;
      } catch (err) {
        return { ok: false, error: { code: "external_failed", retryable: true, messageKey: errorMessage(err) } };
      }
    }
    if (session !== deps.session()) return coordinatorForbiddenOutcome();
    const next = new Map(getLocal().routines);
    const localExisted = next.delete(input.id);
    updateLocal({ routines: next });
    await ctx.data.remove(ROUTINES_STORE_TYPE, routineKey(resolved.owner, input.id)).catch(() => {});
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

  const handoffBot = async (
    input: HandoffBotOptions,
  ): Promise<ActionOutcome<{ readonly job: string; readonly state: string; readonly toBot: string }>> => {
    const srcResolved = resolveBotAndOwner(input.fromBot);
    if (!srcResolved.ok) return srcResolved.outcome;
    const dstResolved = resolveBotAndOwner(input.toBot);
    if (!dstResolved.ok) return dstResolved.outcome;
    if (srcResolved.bot.id === dstResolved.bot.id) {
      return {
        ok: false,
        error: {
          code: "invalid",
          field: "toBot",
          retryable: false,
          messageKey: "Choose a different destination Agent.",
        },
      };
    }

    const cur = getLocal();
    const revision = deps.selectionRevision();
    const srcJobId =
      input.fromJob?.trim() ||
      (cur.activeJobId && cur.byJob.get(cur.activeJobId)?.bot === srcResolved.bot.id ? cur.activeJobId : undefined);
    const agent = ctx["svc.agent"];

    if (agent) {
      updateLocal({ busy: true, clearError: true });
      try {
        const res = await agent.call("handoff", {
          ...(srcJobId ? { fromJob: srcJobId } : {}),
          fromBot: srcResolved.bot.id,
          toBot: dstResolved.bot.id,
          owner: dstResolved.owner,
          toRole: dstResolved.bot.role,
          summary: input.summary,
          ask: input.ask,
          ...(input.uiLang && { uiLang: input.uiLang }),
          ...(input.includeWorkspace !== undefined ? { includeWorkspace: input.includeWorkspace } : {}),
        });
        if (!isDisposed()) {
          if (!srcJobId && deps.selectionRevision() === revision && resolveBotAndOwner(dstResolved.bot.id).ok)
            updateLocal({
              activeBotId: dstResolved.bot.id,
              scope: dstResolved.scope,
              activeJobId: res.job,
            });
          if (srcJobId) {
            deps.followJob(srcJobId);
            deps.followJob(res.job);
          } else {
            await openTask(res.job, false);
          }
          void syncBotsStatus();
        }
        return {
          ok: true,
          data: {
            job: res.job,
            state: res.state,
            toBot: res.toBot ?? dstResolved.bot.id,
          },
        };
      } catch (err) {
        return { ok: false, error: { code: "external_failed", retryable: true, messageKey: errorMessage(err) } };
      } finally {
        if (!isDisposed()) updateLocal({ busy: false });
      }
    }

    const dispatched = await dispatch({
      ask: `[Handoff from ${srcResolved.bot.name}]\nSummary: ${input.summary}\n\nTask: ${input.ask}`,
      bot: dstResolved.bot.id,
      ...(input.uiLang && { uiLang: input.uiLang }),
      scope: dstResolved.scope,
    });
    if (!dispatched.ok) return dispatched;
    return {
      ok: true,
      data: {
        job: dispatched.data.job,
        state: dispatched.data.state,
        toBot: dstResolved.bot.id,
      },
    };
  };

  return {
    syncBotsStatus,
    syncBotBrain,
    syncMemories,
    saveMemory,
    deleteMemory,
    saveRoutine,
    deleteRoutine,
    runRoutine,
    handoffBot,
  };
}
