import { expect, test } from "vitest";
import { hasPendingHandoff } from "../src/handoffs.ts";
import type { DemosEventItem, DemosTaskDetail } from "../src/model.ts";
import { recoveryFor } from "../src/recovery.ts";
import { projectHomeTurns } from "../src/turns.ts";

const route = { fromJob: "source", fromBot: "pol", toBot: "content" };
const assignment = { summary: "Notes", ask: "Prepare the article" };
const outgoing = { ...route, ...assignment, toJob: "target", phase: "sent", state: "running" };
const result = { ...route, toJob: "target", phase: "result", handoffSeq: 2, state: "done", summary: "Edited", deliverableIds: ["article"] };

function event(seq: number, payload: object, kind = "handoff"): DemosEventItem {
  return { seq, kind, at: seq * 100, data: JSON.stringify(payload) };
}

function taskFor(events: DemosEventItem[], incoming = false): DemosTaskDetail {
  const detail: DemosTaskDetail = {
    job: incoming ? "target" : "source",
    bot: incoming ? "content" : "pol",
    owner: "did:zu:city",
    scope: "city",
    role: "general",
    state: "done",
    ask: "",
    steps: 1,
    tokens: 1,
    plan: [],
    checkpoints: [],
    deliverables: [],
    events,
    createdAt: 100,
    updatedAt: 1000,
  };
  return detail;
}

function project(events: DemosEventItem[], incoming = false) {
  return projectHomeTurns(taskFor(events, incoming));
}

test("a result returns to its original request in event order, independent of later work in either chat", () => {
  const events = [
    event(1, { text: "Article" }, "user"),
    event(2, outgoing),
    event(3, { text: "What else?" }, "user"),
    event(4, { ...outgoing, ask: "Second draft" }),
    event(5, result),
    event(6, result),
  ];
  const turns = project(events);
  expect(turns.map((turn) => turn.kind)).toEqual(["user", "user", "handoff", "handoff"]);
  expect(turns[2]).toMatchObject({ ask: "Second draft", state: "running", toJob: "target" });
  expect(turns[3]).toMatchObject({
    ask: assignment.ask,
    state: "done",
    summary: "Edited",
    deliverableIds: ["article"],
    direction: "outgoing",
    toJob: "target",
    handoffSeq: 2,
  });
});

test("mismatched responses never complete a different handoff or leak its text", () => {
  const turns = project([
    event(1, { text: "Article" }, "user"),
    event(2, outgoing),
    event(3, { ...result, toJob: "newer" }),
    event(4, { ...result, fromBot: "someone" }),
    event(5, { ...result, toBot: "other" }),
    event(6, { ...result, fromJob: "different" }),
    event(7, { ...result, handoffSeq: 1 }),
    event(8, { ...result, state: "unknown" }),
  ]);
  expect(turns).toHaveLength(2);
  expect(turns[1]).toMatchObject({ kind: "handoff", state: "running", toJob: "target" });
  expect(JSON.stringify(turns)).not.toContain("Edited");
});

test("results survive a truncated local timeline and legacy handoffs retain their actual destination", () => {
  const turns = project([event(205, result), event(206, { ...route, ...assignment, toJob: "legacy" })]);
  expect(turns[0]).toMatchObject({ state: "done", toJob: "target", summary: "Edited" });
  expect(turns[1]).toMatchObject({ direction: "outgoing", toJob: "legacy", ask: assignment.ask });
  expect(turns[1]).not.toHaveProperty("state");
});

test("only outstanding received statuses keep the source refreshed, including a later resumption", () => {
  const events = [event(2, outgoing)];
  expect(hasPendingHandoff(events)).toBe(true);
  for (const state of ["waiting_approval", "stopped", "running", "failed", "running", "done"]) {
    events.push(event(events.length + 2, { ...result, state }));
    expect(hasPendingHandoff(events)).toBe(state === "running" || state === "waiting_approval");
    expect(project(events)).toMatchObject([{ state, deliverableIds: state === "done" ? ["article"] : [] }]);
  }
  expect(hasPendingHandoff([event(1, { ...route, ...assignment })])).toBe(false);
  expect(hasPendingHandoff([event(1, { ...route, ...assignment, toJob: "legacy" })])).toBe(false);
  expect(hasPendingHandoff([event(2, outgoing), event(3, outgoing), event(4, result)])).toBe(true);
});

test("incoming handoffs link to the source and suppress only the exact generated user or steering prompt", () => {
  const handoff = { ...route, ...assignment };
  const prompt = { text: "[Handoff from pol]\nSummary: Notes\n\nTask: Prepare the article" };
  const text = "[Handoff from pol] editorial guidelines";
  for (const events of [
    [event(1, prompt, "user"), event(2, handoff)],
    [event(1, handoff), event(2, prompt, "user")],
    [event(1, handoff), event(2, prompt, "steer")],
  ]) {
    const turns = project([...events, event(3, { text }, "user")], true);
    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatchObject({ direction: "incoming", fromJob: "source", ask: assignment.ask });
    expect(turns[1]).toMatchObject({ kind: "user", text });
  }
  expect(project([event(1, handoff), event(2, { text }, "user")], true)[1]).toMatchObject({ kind: "user", text });
});

test("delegation appears as one handoff, without a competing interruption until the work is actually stopped", () => {
  const reason = "Waiting for a delegated draft.";
  const parent = {
    ...taskFor([
      event(1, { text: "Draft an article" }, "user"),
      event(2, { ...outgoing, delegated: true }),
      event(3, { reason }, "stopped"),
    ]),
    state: "stopped",
    stopReason: reason,
  };
  expect(projectHomeTurns(parent).map((t) => t.kind)).toEqual(["user", "handoff"]);
  expect(recoveryFor(parent).kind).toBe("blocked");
  const interrupted = { ...parent, events: [...parent.events, event(4, { ...result, state: "stopped", deliverableIds: [] })] };
  expect(projectHomeTurns(interrupted).at(-1)?.kind).toBe("status");
  expect(recoveryFor(interrupted).kind).toBe("resume");
});

test("automatic handoffs show one card and keep model instructions out of the originating chat", () => {
  const request = { tool: "handoff_to_bot", callId: "auto", input: { ask: "Write an article." } };
  const pending = [
    event(1, { text: "Please ask the editor to draft it." }, "user"),
    event(2, request, "tool_call"),
    event(3, { ...outgoing, delegated: true, ask: "Write an article." }),
    event(4, { ...request, result: { ok: true, job: "target" } }, "tool_result"),
  ];
  for (const events of [pending, [...pending, event(5, { ...result, handoffSeq: 3 })]]) {
    const rows = project(events);
    expect(rows.map((t) => t.kind)).toEqual(["user", "handoff"]);
    expect(rows.at(-1)).toMatchObject({ ask: "", toBot: "content" });
  }
  const manual = project([event(2, outgoing), event(3, result)]);
  expect(manual[0]).toMatchObject({ ask: assignment.ask, summary: "Edited" });
  const failed = taskFor([event(1, request, "tool_call"), event(2, { ...request, result: { ok: false } }, "tool_result")]);
  expect(projectHomeTurns({ ...failed, state: "failed", error: "Could not reach the editor." })).toMatchObject([
    { kind: "status", status: "failed", message: "Could not reach the editor." },
  ]);
});
