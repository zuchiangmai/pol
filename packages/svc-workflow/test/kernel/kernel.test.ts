import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { type KernelTask, nextScheduleTime, openKernel, type Stage } from "../../src/kernel/index.ts";

const city = "did:zu:example";
const actor = "did:zu:coordinator";
const stages: Stage[] = [
  { kind: "agent", id: "materials", title: "Materials", prompt: "Find the available public materials." },
  { kind: "agent", id: "match", title: "Match slides", prompt: "Check which slides match the recording." },
  { kind: "review", id: "confirm", title: "Review", returnStageId: "match" },
];
const close: (() => void)[] = [];
afterEach(() => {
  for (const f of close.splice(0).reverse()) f();
});
function open(path = ":memory:") {
  const k = openKernel(path, city);
  close.push(k.close);
  return k;
}
function create(k: ReturnType<typeof openKernel>) {
  const def = { requestId: randomUUID(), actor, name: "Check slides", stages };
  const published = k.publish(def);
  expect(k.publish(def)).toEqual(published);
  const args = { requestId: randomUUID(), ...published, title: "Match", input: "public-replay", config: { rule: "slides", version: 2 } };
  return { args, task: k.create(args) };
}
function command(t: KernelTask) {
  return { requestId: randomUUID(), actor, taskId: t.id, expectedRevision: t.revision };
}
function review(t: KernelTask) {
  if (!t.review) throw new Error("Missing review");
  return { ...command(t), reviewId: t.review.id, subjectHash: t.review.subjectHash };
}
function run(k: ReturnType<typeof openKernel>, t: KernelTask, output: string) {
  const a = k.prepare(t.id, t.revision);
  const receipt = { taskId: t.id, attemptId: a.id, jobId: a.jobId, output };
  return k.finish({ ...receipt, outcome: "succeeded" });
}

it("uses the approved version and original task when replaying a trigger", () => {
  const k = open();
  const { args, task } = create(k);
  expect(k.get(task.id)).toMatchObject({ config: args.config, versionId: args.versionId, currentStage: stages[0] });
  expect(() => k.create({ ...args, input: "another" })).toThrow(expect.objectContaining({ code: "WF_IDEMPOTENCY_CONFLICT" }));
  expect(() => k.create({ ...args, requestId: randomUUID(), versionId: "stale" })).toThrow(
    expect.objectContaining({ code: "WF_VERSION_CHANGED" }),
  );
  const next = run(k, task, "materials available");
  expect(k.create(args)).toEqual(next);
  expect(k.list()).toEqual([next]);
  expect(() => k.get("missing")).toThrow(expect.objectContaining({ code: "WF_NOT_FOUND" }));
});

it("returns only the affected stage and rejects stale approvals", () => {
  const k = open();
  const { task } = create(k);
  const pending = run(k, run(k, task, "two slide decks"), "first suggestion");
  expect(pending.state).toBe("waiting_review");
  const req = review(pending);
  expect(() => k.review({ ...req, subjectHash: "changed", decision: "approved" })).toThrow(
    expect.objectContaining({ code: "WF_SUBJECT_CHANGED" }),
  );
  const rework = k.review({ ...req, decision: "returned", feedback: "Use the public source" });
  expect(rework).toMatchObject({ currentStage: stages[1], outputs: [{ output: "two slide decks" }], feedback: ["Use the public source"] });
  const revised = run(k, rework, "verified second deck");
  expect(() => k.review({ ...req, requestId: randomUUID(), decision: "approved" })).toThrow(
    expect.objectContaining({ code: "WF_STALE_REVISION" }),
  );
  const final = review(revised);
  expect(k.review({ ...final, decision: "approved" })).toMatchObject({
    state: "completed",
    outputs: [{ output: "two slide decks" }, { output: "verified second deck" }],
  });
  expect(k.review({ ...final, decision: "approved" }).revision).toBe(revised.revision + 1);
  expect(() => k.review({ ...final, actor: "someone else", decision: "approved" })).toThrow(
    expect.objectContaining({ code: "WF_IDEMPOTENCY_CONFLICT" }),
  );
});

it("keeps the slot until the host has stopped the active job", () => {
  const k = open();
  const a = create(k).task,
    b = create(k).task;
  const attempt = k.prepare(a.id, a.revision);
  expect(k.cancel(command(k.get(a.id))).state).toBe("terminating");
  expect(() => k.prepare(b.id, b.revision)).toThrow(expect.objectContaining({ code: "WF_SLOT_BUSY" }));
  const stopped = k.finish({ taskId: a.id, attemptId: attempt.id, jobId: attempt.jobId, outcome: "cancelled" });
  expect(stopped.state).toBe("terminated");
  expect(run(k, b, "ready").state).toBe("queued");
});

it("never accepts a different job or replaces the first immutable result", () => {
  const k = open();
  const { task } = create(k);
  const a = k.prepare(task.id, task.revision);
  const result = { taskId: task.id, jobId: a.jobId, attemptId: a.id, output: "public proof" };
  expect(() => k.finish({ ...result, jobId: "foreign", outcome: "succeeded" })).toThrow(
    expect.objectContaining({ code: "WF_EVIDENCE_MISMATCH" }),
  );
  expect(() => k.finish({ ...result, output: " ", outcome: "succeeded" })).toThrow();
  expect(() => k.finish({ ...result, output: "x".repeat(65537), outcome: "succeeded" })).toThrow();
  const done = k.finish({ ...result, outcome: "succeeded" });
  expect(k.finish({ ...result, outcome: "succeeded" })).toEqual(done);
  expect(() => k.finish({ ...result, output: "changed", outcome: "succeeded" })).toThrow();
  expect(k.get(task.id)).toEqual(done);
});

it("recovers both human review and completed work and reconciles an interrupted job only once", () => {
  const temp = mkdtempSync(join(tmpdir(), "city-workflow-"));
  const path = join(temp, "workflow.sqlite");
  close.push(() => rmSync(temp, { recursive: true, force: true }));
  const k = open(path);
  const completed = k.review({ ...review(run(k, run(k, create(k).task, "one"), "two")), decision: "approved" });
  const pending = run(k, run(k, create(k).task, "one"), "two");
  const active = create(k).task;
  const a = k.prepare(active.id, active.revision);
  expect(() => openKernel(path, city)).toThrow(expect.objectContaining({ code: "WF_DB_BUSY" }));
  k.close();
  expect(() => openKernel(path, "other city")).toThrow(expect.objectContaining({ code: "WF_WORKSPACE_MISMATCH" }));
  const after = open(path);
  expect(after.get(completed.id)).toEqual(completed);
  expect(after.get(pending.id)).toEqual(pending);
  const interrupted = after.get(active.id);
  expect(interrupted).toMatchObject({ state: "needs_attention", canRetry: false, attempts: [{ jobId: a.jobId, state: "unknown" }] });
  expect(() => after.retry(command(interrupted))).toThrow(expect.objectContaining({ code: "WF_RETRY_UNKNOWN" }));
  const failed = after.finish({ taskId: active.id, attemptId: a.id, jobId: a.jobId, outcome: "failed", error: "No public slides" });
  expect(failed.canRetry).toBe(true);
  const queued = after.retry(command(failed));
  expect(run(after, queued, "ready").attempts).toHaveLength(2);
});
it("computes a timezone-aware ISO week and skips exhausted once schedules", () => {
  const monday = Date.parse("2026-01-05T09:00:00Z");
  expect(nextScheduleTime({ repeat: "weekly", timeZone: "UTC", time: "09:00", weekdays: [1] }, monday)).toBe(monday + 7 * 86400000);
  expect(nextScheduleTime({ repeat: "once", date: "2026-01-05", timeZone: "UTC", time: "09:00" }, monday)).toBe(null);
  expect(() => nextScheduleTime({ repeat: "weekly", timeZone: "UTC", time: "09:00", weekdays: [0] }, monday)).toThrow();
});
