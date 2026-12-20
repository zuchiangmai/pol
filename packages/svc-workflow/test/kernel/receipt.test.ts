import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { type Actor, openWorkflowStore } from "../../../../vendor/dsh-kanban/index.js";

it("isolates verified Pol receipts from the DSH log path", () => {
  const store = openWorkflowStore(":memory:");
  try {
    const actor: Actor = { kind: "user", id: "coordinator" };
    const city = "city";
    const flow = store.createWorkflow(
      {
        requestId: randomUUID(),
        name: "Check materials",
        workspaceId: city,
        rootPath: tmpdir(),
        executionScope: city,
        definition: { stages: [{ id: "check", title: "Check", kind: "agent", prompt: "Check slides" }] },
      },
      actor,
    );
    const task = store.createTask(
      {
        requestId: randomUUID(),
        workflowId: flow.id,
        expectedVersionId: flow.versionId,
        title: "Check",
        input: { text: "Slides" },
        executionConfig: {},
      },
      actor,
    );
    const attempt = store.prepareAttempt({
      taskId: task.id,
      expectedRevision: task.revision,
      prompt: "Check slides",
      executorSnapshot: { policy: "pol-agent/v1", city },
      ownerInstanceId: randomUUID(),
    });
    const evidence = {
      kind: "pol-job",
      city,
      attemptId: attempt.id,
      jobId: attempt.id,
      taskId: task.id,
      visitId: attempt.visitId,
      promptHash: attempt.promptHash,
      outcome: "failed",
    };
    const data = { attemptId: attempt.id, ownerToken: attempt.ownerToken, outcome: "failed", evidence };
    for (const changed of [
      { jobId: "other" },
      { attemptId: "other" },
      { taskId: "other" },
      { visitId: "other" },
      { city: "other" },
      { promptHash: "other" },
      { kind: "dsh-session-log" },
      { outcome: "succeeded" },
    ]) {
      expect(() => store.finishAttempt({ ...data, evidence: { ...evidence, ...changed } })).toThrow(
        expect.objectContaining({ code: "WF_EVIDENCE_MISMATCH" }),
      );
    }
    expect(store.finishAttempt(data).canRetry).toBe(true);
  } finally {
    store.close();
  }
});
