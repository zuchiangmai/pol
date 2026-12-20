import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import {
  type Actor,
  type Attempt,
  type Change,
  nextScheduleTime as next,
  type Outcome,
  openWorkflowStore,
  type Review,
  type Stage,
  type Task,
} from "../../../../vendor/dsh-kanban/index.js";

export type { Stage };

type Publish = { requestId: string; actor: string; name: string; stages: readonly Stage[] };
type Create = { requestId: string; workflowId: string; versionId: string; title: string; input: string; config?: Record<string, unknown> };
type Receipt = { taskId: string; attemptId: string; jobId: string; outcome: Outcome; output?: string; error?: string };

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}

function human(id: string): Actor {
  if (!id?.trim()) fail("WF_HUMAN_REQUIRED");
  return { kind: "user", id };
}

function digest(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

function expose({ id, taskId, visitId, prompt, state }: Attempt) {
  return { id, jobId: id, taskId, visitId, prompt, state };
}

function view(t: Task) {
  const { id, title, workflowId, revision, currentStage, currentVisitId, review, state, feedback, canRetry, createdAt, updatedAt } = t;
  const outputs = t.effectiveArtifacts.map(({ attemptId, snapshotRef, contentHash, byteLength }) => {
    if (Buffer.byteLength(snapshotRef) !== byteLength || digest(snapshotRef) !== contentHash) fail("WF_ARTIFACT_INVALID");
    return { attemptId, output: snapshotRef };
  });
  return {
    id,
    title,
    workflowId,
    versionId: t.workflowVersionId,
    input: t.input.text,
    config: t.executionConfig,
    state,
    revision,
    currentStage,
    currentVisitId,
    review: review && { id: review.id, subjectHash: review.subjectHash },
    attempts: t.attempts.map(expose),
    outputs,
    feedback,
    canRetry,
    createdAt,
    updatedAt,
  };
}

export type KernelTask = ReturnType<typeof view>;

export function nextScheduleTime(config: Parameters<typeof next>[0], after: number) {
  const { repeat, weekdays, time, date, timeZone } = config;
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) || !timeZone?.trim() || !Number.isSafeInteger(after)) fail("WF_INVALID_SCHEDULE");
  if (repeat === "once") {
    if (
      !date ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date
    )
      fail("WF_INVALID_SCHEDULE");
  } else if (repeat === "weekly") {
    if (!weekdays?.length || !weekdays.every((d) => Number.isInteger(d) && d >= 1 && d <= 7)) fail("WF_INVALID_SCHEDULE");
  } else if (repeat !== "daily") fail("WF_INVALID_SCHEDULE");
  return next(config, after);
}

export function openKernel(path: string, city: string) {
  if (!city.trim()) fail("WF_INVALID_CITY");
  const store = openWorkflowStore(path, city);
  const rootPath = path === ":memory:" ? tmpdir() : dirname(path);
  const ownerInstanceId = randomUUID();
  try {
    store.recoverInterrupted(ownerInstanceId);
  } catch (error) {
    store.close();
    throw error;
  }
  const get = (id: string) => view(store.getTask(id));
  return {
    close: store.close,
    get,
    list: () => store.listTasks(city).map(view),
    publish({ requestId, actor, name, stages }: Publish) {
      const { id, versionId } = store.createWorkflow(
        { requestId, name, workspaceId: city, rootPath, executionScope: city, definition: { stages } },
        human(actor),
      );
      return { workflowId: id, versionId };
    },
    create({ requestId, workflowId, versionId, title, input, config }: Create) {
      if (!versionId) fail("WF_VERSION_CHANGED");
      const t = store.createTask(
        { requestId, workflowId, expectedVersionId: versionId, title, input: { text: input }, executionConfig: config ?? {} },
        { kind: "system", id: city },
      );
      return get(t.id);
    },
    prepare(taskId: string, expectedRevision: number, prompt?: string) {
      const stage = store.getTask(taskId).currentStage;
      if (stage.kind !== "agent") fail("WF_INVALID_STAGE");
      return expose(
        store.prepareAttempt({
          taskId,
          expectedRevision,
          prompt: prompt?.trim() ? prompt : stage.prompt,
          executorSnapshot: { policy: "pol-agent/v1", city },
          ownerInstanceId,
        }),
      );
    },
    finish({ attemptId, taskId, jobId, outcome, error, output }: Receipt) {
      const task = store.getTask(taskId);
      const a = task.attempts.find((item) => item.id === attemptId);
      if (!a || a.id !== jobId) fail("WF_EVIDENCE_MISMATCH");
      if (outcome === "succeeded" && (!output?.trim() || output.length > 65536)) fail("WF_INVALID_ARTIFACT");
      if (a.state === "succeeded" || a.state === "failed" || a.state === "cancelled" || (a.state === "unknown" && outcome === "unknown")) {
        if (
          a.state !== outcome ||
          a.error?.message !== error ||
          (outcome === "succeeded" && task.artifacts.find((item) => item.attemptId === attemptId)?.snapshotRef !== output)
        )
          fail("WF_EVIDENCE_MISMATCH");
        return view(task);
      }
      const artifact =
        outcome === "succeeded" && output
          ? {
              snapshotRef: output,
              contentHash: digest(output),
              byteLength: Buffer.byteLength(output),
              label: "Result",
              mediaType: "text/plain; charset=utf-8",
            }
          : undefined;
      const evidence = {
        kind: "pol-job",
        city,
        taskId,
        attemptId,
        jobId,
        outcome,
        visitId: a.visitId,
        promptHash: a.promptHash,
        ...(artifact ? { outputSha256: artifact.contentHash } : {}),
      };
      return view(
        store.finishAttempt({
          attemptId,
          ownerToken: a.ownerToken,
          outcome,
          evidence,
          ...(artifact ? { artifact } : {}),
          ...(error === undefined ? {} : { error: { message: error } }),
        }),
      );
    },
    review({ actor, ...input }: Review & { actor: string }) {
      return get(store.decideReview(input, human(actor)).id);
    },
    cancel({ actor, ...input }: Change & { actor: string }) {
      return get(store.terminateTask(input, human(actor)).id);
    },
    retry({ actor, ...input }: Change & { actor: string }) {
      return get(store.retryTask(input, human(actor)).id);
    },
  };
}
export type Kernel = ReturnType<typeof openKernel>;
