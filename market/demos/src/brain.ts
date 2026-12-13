import { type ActionOutcome, recapDelay } from "@pol/app-kit";
import { cleanPluginsList, hexId } from "./bots.ts";
import { type DemosCtx, errorMessage } from "./bus.ts";
import type { DispatchOptions, DispatchResult, HandoffBotOptions, SaveMemoryInput, SaveRoutineInput } from "./commands.ts";
import {
  type AgentRoleId,
  type DemosBot,
  type DemosBotStatus,
  type DemosMemoryItem,
  type DemosRoutineItem,
  type DemosScope,
  type DemosTaskDetail,
  isPlainRecord,
} from "./model.ts";
import {
  MEMORIES_STORE_TYPE,
  parseBotStatusItem,
  parseMemoryItem,
  parseRoutineItem,
  ROUTINES_STORE_TYPE,
  serializeMemoryItem,
  serializeRoutineItem,
} from "./storage.ts";

interface BrainStateSlice {
  readonly activeJobId?: string | undefined;
  readonly byJob: ReadonlyMap<string, DemosTaskDetail>;
  readonly botStatuses: ReadonlyMap<string, DemosBotStatus>;
  readonly memories: ReadonlyMap<string, DemosMemoryItem>;
  readonly routines: ReadonlyMap<string, DemosRoutineItem>;
}

interface BrainPatch {
  readonly busy?: boolean;
  readonly activeBotId?: string;
  readonly activeJobId?: string;
  readonly scope?: DemosScope;
  readonly activeRole?: AgentRoleId;
  readonly botStatuses?: ReadonlyMap<string, DemosBotStatus>;
  readonly memories?: ReadonlyMap<string, DemosMemoryItem>;
  readonly routines?: ReadonlyMap<string, DemosRoutineItem>;
  readonly error?: string;
  readonly clearError?: boolean;
}

export function createBrainOperations(deps: {
  readonly ctx: DemosCtx;
  readonly isDisposed: () => boolean;
  readonly getLocal: () => BrainStateSlice;
  readonly selectionRevision: () => number;
  readonly updateLocal: (patch: BrainPatch) => void;
  readonly resolveBotAndOwner: (
    requestedBotId?: string,
  ) =>
    | { readonly ok: true; readonly bot: DemosBot; readonly owner: string }
    | { readonly ok: false; readonly outcome: ActionOutcome<never> };
  readonly openTask: (jobId: string, activate: boolean) => Promise<DemosTaskDetail | undefined>;
  readonly followJob: (jobId: string) => void;
  readonly dispatch: (options: DispatchOptions) => Promise<ActionOutcome<DispatchResult>>;
}) {
  const { ctx, isDisposed, getLocal, updateLocal, resolveBotAndOwner, openTask, dispatch } = deps;

  const syncBotsStatus = async (): Promise<void> => {
    const agent = ctx["svc.agent"];
    if (!agent || isDisposed()) return;
    const view = ctx.city.source.getSnapshot();
    const me = view.me ?? "";
    const cityDid = view.did;
    const canManageCity = me !== "" && cityDid !== "" && view.holders.coordinator.includes(me);
    if (!canManageCity) return;
    try {
      const res = await agent.call("bots-status", { owner: cityDid }).catch(() => ({ bots: [] }));
      if (isDisposed()) return;
      const nextStatuses = new Map(getLocal().botStatuses);
      if (isPlainRecord(res) && Array.isArray(res.bots)) {
        for (const row of res.bots) {
          const parsed = parseBotStatusItem(row);
          if (parsed) nextStatuses.set(parsed.bot, parsed);
        }
      }
      updateLocal({ botStatuses: nextStatuses });
    } catch {
      return;
    }
  };

  const syncBotBrain = async (botId: string, markRead = false, current: () => boolean = () => true): Promise<string | undefined> => {
    const agent = ctx["svc.agent"];
    if (!agent || isDisposed()) return undefined;
    const resolved = resolveBotAndOwner(botId);
    if (!resolved.ok) return undefined;
    try {
      const [homeRes, memRes, routRes] = await Promise.all([
        agent.call("bot-home", { bot: botId, owner: resolved.owner, ...(markRead ? { markRead: true } : {}) }).catch(() => undefined),
        agent.call("memory-list", { bot: botId, owner: resolved.owner }).catch(() => undefined),
        agent.call("routine-list", { bot: botId, owner: resolved.owner }).catch(() => undefined),
      ]);
      if (isDisposed() || !current()) return undefined;
      let homeJobId: string | undefined;

      if (isPlainRecord(homeRes)) {
        const parsedHome = parseBotStatusItem(homeRes);
        if (parsedHome) {
          const prevStatus = getLocal().botStatuses.get(botId);
          const nextStatuses = new Map(getLocal().botStatuses);
          nextStatuses.set(botId, {
            ...parsedHome,
            ...(prevStatus?.tainted === true ? { tainted: true } : {}),
            ...(markRead ? { unread: 0 } : {}),
          });
          updateLocal({ botStatuses: nextStatuses });
        }
        if (typeof homeRes.job === "string" && homeRes.job.trim()) {
          homeJobId = homeRes.job.trim();
        }
      }

      if (isPlainRecord(memRes) && Array.isArray(memRes.memories)) {
        const nextMemories = new Map(getLocal().memories);
        for (const [id, m] of nextMemories) {
          if (m.bot === botId) nextMemories.delete(id);
        }
        for (const rawMem of memRes.memories) {
          const parsed = parseMemoryItem(rawMem);
          if (parsed) {
            nextMemories.set(parsed.id, parsed);
            void ctx.data.write(MEMORIES_STORE_TYPE, parsed.id, serializeMemoryItem(parsed)).catch(() => {});
          }
        }
        updateLocal({ memories: nextMemories });
      }

      if (isPlainRecord(routRes) && Array.isArray(routRes.routines)) {
        const nextRoutines = new Map(getLocal().routines);
        for (const [id, r] of nextRoutines) {
          if (r.bot === botId) nextRoutines.delete(id);
        }
        for (const rawRout of routRes.routines) {
          const parsed = parseRoutineItem(rawRout);
          if (parsed) {
            nextRoutines.set(parsed.id, parsed);
            void ctx.data.write(ROUTINES_STORE_TYPE, parsed.id, serializeRoutineItem(parsed)).catch(() => {});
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
    const now = ctx.clock.now();
    const topic = input.topic?.trim() || "General";
    const agent = ctx["svc.agent"];

    if (agent) {
      try {
        const res = await agent.call("memory-save", {
          bot: resolved.bot.id,
          owner: resolved.owner,
          ...(input.id !== undefined ? { id: input.id } : {}),
          topic,
          text: input.text,
        });
        const parsed = parseMemoryItem(isPlainRecord(res) ? res.memory : undefined);
        if (parsed) {
          const next = new Map(getLocal().memories);
          next.set(parsed.id, parsed);
          updateLocal({ memories: next });
          await ctx.data.write(MEMORIES_STORE_TYPE, parsed.id, serializeMemoryItem(parsed)).catch(() => {});
          return { ok: true, data: { memory: parsed } };
        }
      } catch (err) {
        return { ok: false, error: { code: "external_failed", retryable: true, messageKey: errorMessage(err) } };
      }
    }

    const localMem: DemosMemoryItem = {
      id: input.id?.trim() || `mem_${hexId(ctx.random.bytes(5))}`,
      bot: resolved.bot.id,
      topic,
      text: input.text,
      tainted: false,
      updatedAt: now,
    };
    const next = new Map(getLocal().memories);
    next.set(localMem.id, localMem);
    updateLocal({ memories: next });
    await ctx.data.write(MEMORIES_STORE_TYPE, localMem.id, serializeMemoryItem(localMem)).catch(() => {});
    return { ok: true, data: { memory: localMem } };
  };

  const deleteMemory = async (input: {
    readonly id: string;
    readonly bot?: string;
    readonly dryRun?: boolean;
  }): Promise<ActionOutcome<{ readonly deleted: boolean; readonly id: string; readonly dryRun?: boolean }>> => {
    const existing = getLocal().memories.get(input.id);
    const resolved = resolveBotAndOwner(input.bot ?? existing?.bot);
    if (!resolved.ok) return resolved.outcome;
    if (input.dryRun === true) {
      return { ok: true, data: { deleted: false, id: input.id, dryRun: true } };
    }
    const agent = ctx["svc.agent"];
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
    const next = new Map(getLocal().memories);
    const localExisted = next.delete(input.id);
    updateLocal({ memories: next });
    await ctx.data.remove(MEMORIES_STORE_TYPE, input.id).catch(() => {});
    return { ok: true, data: { deleted: remoteDeleted || localExisted, id: input.id } };
  };

  const saveRoutine = async (input: SaveRoutineInput): Promise<ActionOutcome<{ readonly routine: DemosRoutineItem }>> => {
    const resolved = resolveBotAndOwner(input.bot);
    if (!resolved.ok) return resolved.outcome;
    const curRoutines = getLocal().routines;
    const existing = input.id !== undefined ? curRoutines.get(input.id) : undefined;
    const schedule = input.schedule?.trim() || existing?.schedule;
    const eventType = input.eventType?.trim() || (input.schedule ? undefined : existing?.eventType);
    if (!schedule && !eventType) {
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
          plugins: input.plugins ? [...cleanPluginsList(input.plugins)] : [...resolved.bot.plugins],
        });
        const parsed = parseRoutineItem(isPlainRecord(res) ? res.routine : undefined);
        if (parsed) {
          const next = new Map(getLocal().routines);
          next.set(parsed.id, parsed);
          updateLocal({ memories: getLocal().memories, routines: next });
          await ctx.data.write(ROUTINES_STORE_TYPE, parsed.id, serializeRoutineItem(parsed)).catch(() => {});
          return { ok: true, data: { routine: parsed } };
        }
      } catch (err) {
        return { ok: false, error: { code: "external_failed", retryable: true, messageKey: errorMessage(err) } };
      }
    }

    if (recapDelay(schedule) !== undefined)
      return { ok: false, error: { code: "external_failed", retryable: true, messageKey: "Connect to the city to manage event recaps." } };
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
      plugins: input.plugins ? cleanPluginsList(input.plugins) : resolved.bot.plugins,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    const next = new Map(getLocal().routines);
    next.set(localRout.id, localRout);
    updateLocal({ routines: next });
    await ctx.data.write(ROUTINES_STORE_TYPE, localRout.id, serializeRoutineItem(localRout)).catch(() => {});
    return { ok: true, data: { routine: localRout } };
  };

  const deleteRoutine = async (input: {
    readonly id: string;
    readonly bot?: string;
    readonly dryRun?: boolean;
  }): Promise<ActionOutcome<{ readonly deleted: boolean; readonly id: string; readonly dryRun?: boolean }>> => {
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
    const next = new Map(getLocal().routines);
    const localExisted = next.delete(input.id);
    updateLocal({ routines: next });
    await ctx.data.remove(ROUTINES_STORE_TYPE, input.id).catch(() => {});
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
            updateLocal({ activeJobId: job, activeBotId: resolved.bot.id, scope: "city", activeRole: resolved.bot.role });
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
    if (recapDelay(existing.schedule) !== undefined)
      return { ok: false, error: { code: "external_failed", retryable: true, messageKey: "Connect to the city to manage event recaps." } };
    const dispatched = await dispatch({
      ask: existing.prompt,
      bot: existing.bot,
      role: existing.role,
      scope: "city",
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
              scope: "city",
              activeRole: dstResolved.bot.role,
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
      role: dstResolved.bot.role,
      ...(input.uiLang && { uiLang: input.uiLang }),
      scope: "city",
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
    saveMemory,
    deleteMemory,
    saveRoutine,
    deleteRoutine,
    runRoutine,
    handoffBot,
  };
}
