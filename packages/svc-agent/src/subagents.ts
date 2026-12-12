import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, defineExtension, defineTask, Harness, type TaskId, type TaskOutcome } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

export type SubagentBatch = { mode: "parallel" | "chain"; tasks: string[] };
export type SubagentRequest = SubagentBatch | { mode: "recover" };
type Result = { status: "completed"; result: string } | { status: "failed" | "aborted" };
type Checkpoint = { phase: "start" } | { phase: "collect"; children: TaskId<string>[] };
const kind = "pol.subagents";
const childKind = "pol.subagent";

function reviewResult(outcome?: TaskOutcome<unknown>): Result {
  if (!outcome || outcome.status === "aborted") return { status: "aborted" };
  if (outcome.status !== "completed" || typeof outcome.result !== "string") return { status: "failed" };
  return { status: "completed", result: outcome.result };
}

export async function recoverSubagents(path: string, signal: AbortSignal): Promise<Result[]> {
  const context = withAbortSignal(signal, BACKGROUND_CONTEXT);
  const storage = await openNodeSqliteStorage(path);
  try {
    const rows = await storage.scanTasks({ kind: childKind }, 3, undefined, context);
    return rows.items.map(({ state }) => reviewResult(state.status === "terminal" ? state.outcome : undefined));
  } finally {
    await storage.close(BACKGROUND_CONTEXT);
  }
}

export async function runSubagents(
  path: string,
  batch: SubagentBatch,
  signal: AbortSignal,
  invoke: (brief: string, signal: AbortSignal) => Promise<string>,
): Promise<Result[]> {
  signal.throwIfAborted();
  const child = defineTask<string, { phase: "run" }, string>({
    name: childKind,
    version: 1,
    initial: () => ({ phase: "run" }),
    phases: {
      async run(task, runtime, ctx) {
        const active = AbortSignal.any([signal, runtime.signal]);
        let result: string;
        try {
          active.throwIfAborted();
          result = await invoke(task.input, active);
          active.throwIfAborted();
        } catch {
          if (active.aborted) return;
          await runtime.commit(() => ({ status: "terminal", outcome: { status: "failed", error: { message: "Subagent failed." } } }), ctx);
          return;
        }
        await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result } }), ctx);
      },
    },
    async abort(_, runtime, ctx) {
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
    },
  });
  const parent = defineTask<SubagentBatch, Checkpoint, Result[]>({
    name: kind,
    version: 1,
    initial: () => ({ phase: "start" }),
    phases: {
      async start(task, runtime, ctx) {
        await runtime.commit(async (tx) => {
          const children: TaskId<string>[] = [];
          const count = task.input.mode === "parallel" ? task.input.tasks.length : 1;
          for (const brief of task.input.tasks.slice(0, count)) {
            children.push(await tx.createTask(child, brief, { ownership: { kind: "task", taskId: task.id }, abandonOnRestart: true }));
          }
          return { status: "waiting", checkpoint: { phase: "collect", children }, on: children, policy: "allSettled" };
        }, ctx);
      },
      async collect(task, runtime, ctx) {
        const { children } = task.state.checkpoint;
        const outcomes = await runtime.outcomes(children, ctx);
        const next = task.input.tasks[children.length];
        const previous = outcomes.at(-1);
        await runtime.commit(async (tx) => {
          if (next && previous?.status === "completed") {
            const brief = next.includes("{previous}")
              ? next.replace("{previous}", () => previous.result)
              : `${next}\n\nPrevious result:\n${previous.result}`;
            const id = await tx.createTask(child, brief, { ownership: { kind: "task", taskId: task.id }, abandonOnRestart: true });
            return { status: "waiting", checkpoint: { phase: "collect", children: [...children, id] }, on: [id], policy: "allSettled" };
          }
          const result = outcomes.map(reviewResult);
          return { status: "terminal", outcome: { status: "completed", result } };
        }, ctx);
      },
    },
    async abort(_, runtime, ctx) {
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
    },
  });
  const registry = createRegistry();
  registry.install(defineExtension({ name: kind, tasks: [child, parent] }));
  const context = withAbortSignal(signal, BACKGROUND_CONTEXT);
  const harness = await Harness.open(await openNodeSqliteStorage(path), { models: createModels(), registry }, BACKGROUND_CONTEXT);
  try {
    const root = await harness.root(context);
    const id = await root.commit(async (tx) => {
      const existing = (await tx.scanTasks({ kind }, 1)).items[0];
      if (existing) return existing.id as TaskId<Result[]>;
      return tx.createTask(parent, batch, { ownership: { kind: "conversation" } });
    }, context);
    const { outcome } = (await harness.waitForTask(id, context)).state;
    if (outcome.status !== "completed") throw new Error("Subagent workflow interrupted.");
    return outcome.result;
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }
}
