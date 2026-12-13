import { expect, test } from "vitest";
import { projectChat } from "../src/chat.ts";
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

test.each(["stopped", "failed"])("only the task outcome remains in chat when a task is %s", (state) => {
  const events = [...work, event(8, "assistant", { text: "Unconfirmed", awaitingVerification: true })];
  const turns = projectHomeTurns(conversation(events, state));
  expect(turns.map((turn) => turn.kind)).toEqual(["user", "status"]);
  expect(turns[1]).toMatchObject({ status: state });
  expect(JSON.stringify(turns)).not.toMatch(/Checking the calendar|Verifying dates|pol events list|Assembly/);
});

test("verified replies, a legacy answer, web citations and a live draft stay in the chat", () => {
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
  expect(turns.map((turn) => turn.kind)).toEqual(["user", "assistant", "user", "assistant", "assistant", "assistant"]);
  expect(turns[1]).toMatchObject({ text: "Assembly starts at noon." });
  expect(turns[3]).toMatchObject({ text: "The main hall." });
  expect(turns[4]).toMatchObject({ text: "The venue was confirmed.", citations: [{ url: "https://example.org/hall" }] });
  expect(turns[5]).toMatchObject({ text: "The address is", streaming: true });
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
  expect(turns.map((turn) => turn.kind)).toEqual(["user", "user"]);
  expect(JSON.stringify(turns)).not.toMatch(/I will check\.|Unavailable|pol events list/);
  expect(resolveLiveActivityStatus(task, turns, 500)).toMatchObject({ labelKey: "Searching the web" });
});

test("a refused call in a partial snapshot never looks like work in progress", () => {
  const task = {
    ...conversation(
      [event(5, "tool_call", { callId: "x", tool: "bash" }), event(6, "tool_result", { callId: "x", tool: "bash", ok: false })],
      "running",
    ),
    ask: "Check the schedule",
  };
  const turns = projectHomeTurns(task);
  expect(resolveLiveActivityStatus(task, turns, 500)).toMatchObject({ labelKey: "Thinking carefully" });
  expect(turns.map((turn) => turn.kind)).toEqual(["user"]);
});

test("a previous task keeps its failure message without carrying tool steps into a new conversation turn", () => {
  const previous = {
    ...conversation(
      [
        event(1, "user", { text: "Transcribe the talk", inChat: true }),
        event(2, "tool_call", { tool: "transcribe_audio", callId: "a" }),
        event(3, "error", { error: "Audio unavailable" }),
      ],
      "failed",
    ),
    job: "old",
    error: "Audio unavailable",
    updatedAt: 500,
  };
  const current = conversation([event(4, "user", { text: "Hello", inChat: true })], "running");
  const { turns, rows } = projectChat(current, [previous]);
  expect(rows.map(({ turn }) => turn.kind)).toEqual(["user", "status", "user"]);
  expect(rows[1]?.turn).toMatchObject({ status: "failed", message: "Audio unavailable" });
  expect(resolveLiveActivityStatus(current, turns, 500)).toMatchObject({ labelKey: "Thinking carefully" });
});

test("only unfinished calls in the current request can supply progress", () => {
  const events = [
    event(1, "user", { text: "Find the recording" }),
    event(2, "tool_call", { callId: "old", tool: "read" }),
    event(3, "user", { text: "Transcribe the recording" }),
    event(4, "tool_call", { callId: "a", tool: "transcribe_audio" }),
    event(5, "tool_call", { callId: "b", tool: "web_search" }),
    event(6, "tool_result", { callId: "b", tool: "web_search", ok: false }),
    event(7, "tool_result", { callId: "a", tool: "transcribe_audio", ok: true }),
  ];
  const progress = (count: number) => {
    const task = conversation(events.slice(0, count), "running");
    return resolveLiveActivityStatus(task, projectHomeTurns(task), 500).labelKey;
  };
  expect(progress(3)).toBe("Thinking carefully");
  expect(progress(5)).toBe("Searching the web");
  expect(progress(6)).toBe("Transcribing audio");
  expect(progress(7)).toBe("Thinking carefully");
});

test("after a tool finishes only this turn’s in-progress plan step can take over its label", () => {
  const title = "Reviewing the schedule";
  const events = [...work, event(8, "plan", { steps: [{ title, status: "in_progress" }] })];
  const progress = (status: "in_progress" | "done", followup = false) => {
    const task = conversation(followup ? [...events, event(9, "user", { text: "在吗" })] : events, "running");
    return resolveLiveActivityStatus({ ...task, plan: [{ title, status }] }, projectHomeTurns(task), 500);
  };
  expect(progress("in_progress")).toMatchObject({ labelText: title });
  expect(progress("done")).toMatchObject({ labelKey: "Thinking carefully" });
  expect(progress("in_progress", true)).toMatchObject({ labelKey: "Thinking carefully" });
});

test("a cached preview cannot reintroduce commentary or unverified output as a reply", () => {
  const task = conversation([...work, event(8, "assistant", { awaitingVerification: true, text: "Published." })], "stopped");
  for (const text of ["Published.", "Verifying dates"]) {
    expect(projectHomeTurns({ ...task, text }).map((turn) => turn.kind)).toEqual(["user", "status"]);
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
  expect(status.labelKey).toBe("Searching the web");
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
  expect(turns.map((turn) => turn.kind)).toEqual(["user", "ask_card", "permission_card", "handoff"]);
  expect(turns[1]).toMatchObject({ answer: "Yes" });
  expect(turns[2]).toMatchObject({ status: "denied" });
  expect(resolveLiveActivityStatus(task, turns, 500)).toMatchObject({ labelKey: "Searching the web" });
});
