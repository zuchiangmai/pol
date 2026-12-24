import { expect, test } from "vitest";
import { projectAgentEvents, resumeAgentInput } from "../src/agent-events.ts";
import type { DemosTaskDetail } from "../src/model.ts";
import { withEntries } from "./test-entries.ts";

const base: DemosTaskDetail = {
  job: "job",
  bot: "demos",
  owner: "owner",
  scope: "self",
  role: "general",
  state: "running",
  ask: "Show availability",
  steps: 1,
  tokens: 0,
  events: [],
  deliverables: [],
  plan: [],
  checkpoints: [],
  createdAt: 1,
  updatedAt: 2,
};
const question = { ...base, state: "waiting_approval", question: { callId: "ask", prompt: "Which room?", options: ["Studio", "Gallery"] } };
const decision = { ...base, state: "waiting_approval", pending: { callId: "book", tool: "book", input: "sensitive" } };
const resume = (interruptId: string, payload?: unknown) => ({
  threadId: base.job,
  resume: [payload === undefined ? { interruptId, status: "cancelled" } : { interruptId, status: "resolved", payload }],
});

test("a reply streams once, appends only new text, and closes before the run", () => {
  const start = projectAgentEvents({ ...base, draftText: "Free" });
  expect(start.events.map(({ type }) => type)).toEqual(["RUN_STARTED", "STATE_SNAPSHOT", "TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT"]);
  expect(projectAgentEvents({ ...base, draftText: "Free" }, start.cursor).events).toEqual([]);
  const done = { ...base, state: "done", steps: 2, text: "Free at 2" };
  const end = projectAgentEvents(done, start.cursor);
  expect(end.events).toMatchObject([
    {
      type: "STATE_DELTA",
      delta: [
        { op: "replace", path: "/state", value: "done" },
        { op: "replace", path: "/steps", value: 2 },
      ],
    },
    { type: "TEXT_MESSAGE_CONTENT", delta: " at 2" },
    { type: "TEXT_MESSAGE_END" },
    { type: "RUN_FINISHED", runId: start.cursor.runId, outcome: { type: "success" } },
  ]);
  expect(projectAgentEvents(done, end.cursor).events).toEqual([]);
});

test("a rewritten or cleared draft replaces the original message in place and preserves earlier replies", () => {
  const prior = projectAgentEvents({ ...base, state: "done", text: "Hello" });
  const a = projectAgentEvents({ ...base, draftText: "Friday" }, prior.cursor);
  const b = projectAgentEvents({ ...base, draftText: "Sunday" }, a.cursor);
  const messageId = `${a.cursor.runId}:reply`;
  expect(b.events).toMatchObject([
    { type: "TEXT_MESSAGE_END", messageId },
    { type: "MESSAGES_SNAPSHOT", messages: [{ content: "Hello" }, { id: messageId, role: "assistant", content: "Sunday" }] },
  ]);
  const c = projectAgentEvents({ ...base, draftText: "Sunday." }, b.cursor);
  expect(c.events).toMatchObject([
    { type: "TEXT_MESSAGE_START", messageId },
    { type: "TEXT_MESSAGE_CONTENT", messageId, delta: "." },
  ]);
  const d = projectAgentEvents(base, c.cursor);
  expect(d.events.at(-1)).toMatchObject({ type: "MESSAGES_SNAPSHOT", messages: [{ content: "Hello" }] });
  const switched = projectAgentEvents({ ...base, job: "other" }, d.cursor);
  expect(switched.cursor.history).toEqual([]);
  expect(switched.events[0]).toMatchObject({ type: "RUN_STARTED", threadId: "other" });
  expect(projectAgentEvents({ ...base, owner: "other" }, d.cursor).cursor.history).toEqual([]);
  expect(projectAgentEvents({ ...base, bot: "other" }, d.cursor).cursor.history).toEqual([]);
  expect(projectAgentEvents({ ...base, accessError: true }, d.cursor).cursor.history).toEqual([]);
});

test("an interrupt carries resumable snapshots, no raw arguments, and a subsequent run has its own identity", () => {
  const first = projectAgentEvents(base);
  const paused = projectAgentEvents(decision, first.cursor);
  expect(paused.events).toMatchObject([
    { type: "STATE_SNAPSHOT", snapshot: { state: "waiting_approval" } },
    { type: "MESSAGES_SNAPSHOT" },
    { type: "RUN_FINISHED", outcome: { type: "interrupt", interrupts: [{ id: "book", reason: "confirmation" }] } },
  ]);
  expect(JSON.stringify(paused)).not.toContain("sensitive");
  expect(projectAgentEvents(decision, paused.cursor).events).toEqual([]);
  expect(projectAgentEvents(base, paused.cursor).cursor.runId).not.toEqual(first.cursor.runId);
  expect(projectAgentEvents(question).events.at(-1)).toMatchObject({ outcome: { interrupts: [{ id: "ask", reason: "input_required" }] } });
});

test("cancelled and failed runs never produce a successful outcome or expose a raw error", () => {
  const first = projectAgentEvents({ ...base, draftText: "Unfinished" });
  const stop = projectAgentEvents({ ...base, state: "stopped" }, first.cursor);
  expect(stop.events.at(-1)).toMatchObject({ type: "RUN_FINISHED", outcome: { type: "cancelled" } });
  const limited = projectAgentEvents({ ...base, state: "stopped", stopReason: "step limit reached" }, first.cursor);
  expect(limited.events.at(-1)?.type).toBe("RUN_ERROR");
  const failure = projectAgentEvents({ ...base, state: "failed", error: "sensitive" }, first.cursor);
  expect(failure.events.at(-1)?.type).toBe("RUN_ERROR");
  expect(JSON.stringify(failure)).not.toContain("sensitive");
  expect(projectAgentEvents({ ...base, state: "waiting_approval" }).events.at(-1)?.type).toBe("RUN_ERROR");
});

test("resumes only a currently waiting call on that thread, with the permitted input shape", () => {
  const approve = resume("book", { allow: true });
  expect(resumeAgentInput(decision, approve)).toEqual({ job: "job", callId: "book", choice: "", allow: true });
  expect(resumeAgentInput(decision, resume("book", { allow: false }))).toEqual(resumeAgentInput(decision, resume("book")));
  expect(resumeAgentInput(decision, resume("book"))).toEqual({ job: "job", callId: "book", choice: "", allow: false });
  expect(resumeAgentInput(question, resume("ask", { choice: " Studio " }))).toEqual({
    job: "job",
    callId: "ask",
    choice: "Studio",
    allow: true,
  });
  expect(resumeAgentInput(question, resume("ask"))).toEqual({ job: "job", callId: "ask", choice: "", allow: false, skip: true });
  for (const input of [
    null,
    { ...approve, threadId: "other" },
    { ...approve, resume: [...approve.resume, ...approve.resume] },
    resume("other", { allow: true }),
    resume("book", { allow: 1 }),
    resume("book", { allow: true, input: {} }),
    { threadId: "job", resume: [{ interruptId: "book", status: "cancelled", payload: { allow: true } }] },
  ])
    expect(resumeAgentInput(decision, input)).toBeUndefined();
  expect(resumeAgentInput({ ...decision, state: "done" }, approve)).toBeUndefined();
  expect(resumeAgentInput({ ...decision, accessError: true }, approve)).toBeUndefined();
  expect(resumeAgentInput({ ...decision, question: question.question }, approve)).toBeUndefined();
  expect(resumeAgentInput(question, resume("ask", { choice: " " }))).toBeUndefined();
  expect(resumeAgentInput(question, resume("ask", { choice: "x".repeat(2001) }))).toBeUndefined();
});

test("one live job streams a tool and a report without revealing raw arguments and stops at an identity change", async () => {
  const { watchAgentEvents } = await import("../src/agent-events.ts");
  const { reportActivity } = await import("@pol/app-kit");
  const activity = reportActivity("report", { kind: "chart", rows: [{ label: "Garden", value: 4 }] });
  const task: DemosTaskDetail = withEntries({
    ...base,
    events: [{ kind: "tool_call", seq: 1, at: 1, data: JSON.stringify({ callId: "c1", tool: "call", args: { private: "hidden-input" } }) }],
  });
  let snapshot = { city: "city", me: task.owner, activeBot: { id: task.bot }, active: task };
  let listener: (() => void) | undefined;
  const events: unknown[] = [];
  const stop = watchAgentEvents(
    {
      getSnapshot: () => snapshot,
      subscribe(fn) {
        listener = fn;
        return () => {
          listener = undefined;
        };
      },
    },
    task.job,
    (e) => events.push(e),
  );
  snapshot = {
    ...snapshot,
    active: withEntries({
      ...task,
      entries: undefined,
      draftText: "Rooms",
      events: [...task.events, { kind: "tool_result", seq: 2, at: 2, data: JSON.stringify({ callId: "c1", result: "hidden-output" }) }],
      deliverables: [
        { id: "report", kind: "report", title: "Rooms", summary: "Rooms", createdAt: 2, blobs: [], body: JSON.stringify({ activity }) },
      ],
    }),
  };
  listener?.();
  listener?.();
  snapshot = { ...snapshot, me: "other" };
  listener?.();
  expect(listener).toBeUndefined();
  expect(events.at(-1)).toMatchObject({ type: "RUN_ERROR" });
  expect(events.filter((e) => JSON.stringify(e).includes("ACTIVITY_SNAPSHOT"))).toEqual([activity]);
  expect(events).toContainEqual(expect.objectContaining({ type: "TOOL_CALL_RESULT", toolCallId: "c1" }));
  expect(JSON.stringify(events)).not.toMatch(/hidden-input|hidden-output/);
  stop();
});
