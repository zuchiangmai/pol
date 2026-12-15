import { RECAP_BOT, RECAP_TASK_PREFIX, recapDelay } from "@pol/app-kit";
import type { Storage } from "@pol/host";
import { editorialInstructions } from "./editorial-skills.ts";
import { nextRecap, type RecapOptions, recapVersion } from "./recap-sources.ts";
import type { RoutineTickOutcome } from "./routines.ts";
import type { AgentRunner } from "./runner.ts";
import type { AgentRoutineRow, AgentStore } from "./store.ts";

export interface RecapRoutineContext {
  readonly city: string;
  readonly store: AgentStore;
  readonly storage?: Storage;
  readonly runner: AgentRunner;
  readonly isCoordinator: (asker: string) => boolean;
  readonly is?: RecapOptions["is"];
  readonly keepBlob?: RecapOptions["keepBlob"];
  readonly isDisposed: () => boolean;
  readonly now: () => number;
}

export function isRecapRoutine(schedule: string | undefined): boolean {
  return recapDelay(schedule) !== undefined;
}

export async function runRecapRoutine(
  ctx: RecapRoutineContext,
  routine: AgentRoutineRow,
  now: number,
  manualAsker?: string,
): Promise<RoutineTickOutcome> {
  const base = { id: routine.id, bot: routine.bot };
  const skip = (status: string): RoutineTickOutcome => ({ ...base, triggered: false, status });
  const manual = manualAsker !== undefined;
  const asker = manualAsker ?? routine.asker;
  const delay = recapDelay(routine.schedule);
  const storage = ctx.storage;
  const current = () => {
    const saved = ctx.store.getRoutine(ctx.city, routine.id);
    return (
      !ctx.isDisposed() &&
      saved?.owner === ctx.city &&
      (manual || saved.enabled) &&
      saved.bot === RECAP_BOT &&
      saved.updatedAt === routine.updatedAt &&
      saved.schedule === routine.schedule &&
      saved.asker === routine.asker &&
      saved.prompt === routine.prompt &&
      saved.lastCursor === routine.lastCursor &&
      saved.lastJob === routine.lastJob &&
      ctx.isCoordinator(asker)
    );
  };
  if (!storage || delay === undefined || !current()) return skip("unavailable");
  const history = ctx.store.recapHistory(ctx.city);
  if (history.some((h) => h.state === "queued" || h.state === "running" || h.state === "waiting_approval")) {
    return skip("already_running");
  }
  const resumedAt = Number(routine.lastCursor);
  const input = await nextRecap({
    storage,
    city: ctx.city,
    now,
    delay,
    since: Number.isSafeInteger(resumedAt) ? Math.max(routine.createdAt, resumedAt) : routine.createdAt,
    manual,
    history,
    ...(ctx.is ? { is: ctx.is } : {}),
    ...(ctx.keepBlob ? { keepBlob: ctx.keepBlob } : {}),
  });
  if (!input) return skip("no_new_materials");
  const { source, material, version, attempt } = input;
  return ctx.store.transaction(() => {
    if (!current() || recapVersion(storage, ctx.city) !== version) return skip("materials_changed");
    if (ctx.store.recapHistory(ctx.city).filter((h) => h.id === source.id).length !== attempt - 1) return skip("already_started");
    const ask = [
      `${RECAP_TASK_PREFIX + source.id}]`,
      editorialInstructions(!!source.audio),
      `Apply compatible style preferences to the Edited Article only: ${routine.prompt}`,
    ].join("\n");
    const started = ctx.runner.start(
      asker,
      {
        id: `recap-${source.id}-${attempt}`,
        bot: routine.bot,
        continueBot: false,
        owner: routine.owner,
        role: "editor",
        profile: "writing",
        uses: ["blobs", "vision"],
        plugins: [],
        ask,
        attachments: [{ name: "session.json", mime: "application/json", text: material }, ...input.attachments],
      },
      {
        kind: "routine",
        eventPayload: {
          routineId: routine.id,
          name: routine.name,
          triggerKind: "schedule",
          schedule: routine.schedule,
          manual,
          recap: source,
        },
        incrementUnreadOnDone: true,
        onComplete: (jobId, state) => {
          if (ctx.store.getRoutine(ctx.city, routine.id)?.lastJob === jobId) {
            ctx.store.updateRoutineRun(ctx.city, routine.id, { lastStatus: state, updatedAt: ctx.now() });
          }
        },
      },
    );
    ctx.store.updateRoutineRun(ctx.city, routine.id, { lastRunAt: now, lastStatus: "running", lastJob: started.job, updatedAt: now });
    return { ...base, triggered: true, job: started.job, status: "running" };
  });
}
