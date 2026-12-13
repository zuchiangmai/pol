import { expect, test } from "vitest";
import { mergeRemoteTaskSnapshot } from "../src/remote.ts";
import { projectHomeTurns, resolveLiveActivityStatus } from "../src/turns.ts";

function event(seq: number, kind: string, payload: object) {
  return { seq, at: seq * 10, kind, data: JSON.stringify(payload) };
}

function conversation(events: ReturnType<typeof event>[], state = "done", draftText = "") {
  return mergeRemoteTaskSnapshot({
    jobId: "report",
    cityDid: "did:zu:city",
    now: 200,
    appendEvents: false,
    remote: { state, steps: 4, tokens: 90, draftText, events },
  });
}

const work = [
  event(1, "user", { text: "Find the next event" }),
  event(2, "assistant", { text: "Checking the calendar", calls: 1 }),
  event(3, "tool_call", { callId: "a", tool: "list_services", input: {} }),
  event(4, "tool_result", { callId: "a", tool: "list_services", result: { services: ["events"] } }),
  event(5, "assistant", { text: "Verifying dates", calls: 1 }),
  event(6, "tool_call", { callId: "b", tool: "bash", input: { command: "pol events list" } }),
  event(7, "tool_result", { callId: "b", tool: "bash", result: { output: "Assembly" } }),
];

test.each(["stopped", "failed"])("one activity retains the intermediate work when a task is %s", (state) => {
  const events = [...work, event(8, "assistant", { text: "Unconfirmed", awaitingVerification: true })];
  const turns = projectHomeTurns(conversation(events, state));
  expect(turns.map((turn) => turn.kind)).toEqual(["user", "tools", "status"]);
  expect(turns[1]).toMatchObject({
    traces: [
      { tool: "list_services", pending: false, ok: true },
      { tool: "bash", pending: false, ok: true },
    ],
  });
  expect(JSON.stringify(turns)).not.toMatch(/Checking the calendar|Verifying dates|pol events list|Assembly/);
});

test("verified replies, a legacy answer and a live draft stay in the chat, outside their activity", () => {
  const task = conversation(
    [
      ...work,
      event(8, "done", { verified: true, text: "Assembly starts at noon." }),
      event(9, "user", { text: "Where?" }),
      event(10, "assistant", { text: "The main hall." }),
      event(11, "tool_call", { callId: "c", tool: "web_search" }),
      event(12, "tool_result", { callId: "c", tool: "web_search", result: { results: [{ url: "https://example.org/hall" }] } }),
      event(13, "assistant", { calls: 0, text: "The venue was confirmed." }),
    ],
    "running",
    "The address is",
  );
  const turns = projectHomeTurns(task);
  expect(turns.map((turn) => turn.kind)).toEqual(["user", "tools", "assistant", "user", "assistant", "tools", "assistant", "assistant"]);
  expect(turns[2]).toMatchObject({ text: "Assembly starts at noon." });
  expect(turns[4]).toMatchObject({ text: "The main hall." });
  expect(turns[6]).toMatchObject({ text: "The venue was confirmed.", citations: [{ url: "https://example.org/hall" }] });
  expect(turns[7]).toMatchObject({ text: "The address is", streaming: true });
});

test("a new request owns its activity, even when an old result arrives late", () => {
  const task = conversation(
    [
      ...work.slice(0, -1),
      event(7, "steer", { text: "Use the other calendar." }),
      event(8, "tool_result", { callId: "b", tool: "bash", result: { error: "Unavailable" } }),
      event(9, "assistant", { text: "I will check.", calls: 1 }),
      event(10, "tool_call", { callId: "c", tool: "web_search" }),
    ],
    "running",
  );
  const turns = projectHomeTurns(task);
  expect(turns.map((turn) => turn.kind)).toEqual(["user", "tools", "user", "tools"]);
  const groups = turns.filter((turn) => turn.kind === "tools");
  expect(groups[0]?.traces.at(-1)).toMatchObject({ callId: "b", pending: false, ok: false });
  expect(groups[1]?.traces).toMatchObject([{ callId: "c", pending: true }]);
  expect(JSON.stringify(turns)).not.toMatch(/I will check\.|Unavailable|pol events list/);
  expect(resolveLiveActivityStatus(task, turns, 500)).toMatchObject({ labelKey: "Searching the web" });
});

test("a partial snapshot stays in the right order and never marks a refused call successful", () => {
  const task = {
    ...conversation(
      [event(5, "tool_call", { callId: "x", tool: "bash" }), event(6, "tool_result", { callId: "x", tool: "bash", ok: false })],
      "running",
    ),
    ask: "Check the schedule",
  };
  const turns = projectHomeTurns(task);
  expect(turns.map((turn) => turn.kind)).toEqual(["user", "tools"]);
  expect(turns[1]).toMatchObject({ traces: [{ ok: false }] });
  expect(resolveLiveActivityStatus(task, turns, 500).group).toBe(turns[1]);
});

test("a cached preview cannot reintroduce commentary or unverified output as a reply", () => {
  const task = conversation([...work, event(8, "assistant", { awaitingVerification: true, text: "Published." })], "stopped");
  for (const text of ["Published.", "Verifying dates"]) {
    expect(projectHomeTurns({ ...task, text }).map((turn) => turn.kind)).toEqual(["user", "tools", "status"]);
  }
  expect(projectHomeTurns({ ...task, text: "Previous answer" })).toContainEqual(
    expect.objectContaining({ kind: "assistant", text: "Previous answer" }),
  );
});

test("an answer starts a fresh activity instead of counting time spent waiting for the owner", () => {
  const answeredAt = 240 * 60_000;
  const task = conversation(
    [
      ...work,
      event(8, "question", { callId: "q", prompt: "Which lecture?" }),
      { ...event(9, "approval_res", { callId: "q", tool: "ask_owner", allow: true, answer: "Sleep" }), at: answeredAt },
      { ...event(10, "tool_call", { callId: "slides", tool: "web_search" }), at: answeredAt + 100 },
    ],
    "running",
  );
  const turns = projectHomeTurns(task);
  const status = resolveLiveActivityStatus(task, turns, answeredAt + 15_000);
  expect(status.elapsedMinutes).toBe(0);
  expect(status.group?.traces.map((trace) => trace.callId)).toEqual(["slides"]);
  expect(resolveLiveActivityStatus(task, turns, answeredAt + 120_000).elapsedMinutes).toBe(2);
});

test("approvals, answers and requests from another Bot never disappear into activity", () => {
  const task = conversation(
    [
      ...work,
      event(8, "question", { callId: "q", prompt: "Include a map?", options: ["Yes", "No"] }),
      event(9, "approval_res", { callId: "q", tool: "ask_owner", allow: true, answer: "Yes" }),
      event(10, "tool_call", { callId: "p", tool: "publish_city_notice" }),
      event(11, "tool_result", { callId: "p", tool: "publish_city_notice", result: { denied: true } }),
      event(12, "tool_call", { callId: "c", tool: "read" }),
      event(13, "tool_result", { callId: "c", tool: "read", result: { output: "File" } }),
      event(14, "handoff", { fromBot: "content", toBot: "pol", ask: "Check the venue" }),
      event(15, "tool_call", { callId: "d", tool: "web_search" }),
    ],
    "running",
  );
  const turns = projectHomeTurns(task);
  expect(turns.map((turn) => turn.kind)).toEqual(["user", "tools", "ask_card", "tools", "permission_card", "handoff", "tools"]);
  expect(turns[2]).toMatchObject({ answer: "Yes" });
  expect(turns[4]).toMatchObject({ status: "denied" });
  expect(turns[6]).toMatchObject({ traces: [{ callId: "d" }] });
});
