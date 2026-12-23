import { expect, test } from "vitest";
import { mergeRemoteTaskSnapshot } from "../src/remote.ts";
import { projectHomeTurns } from "../src/turns.ts";
import { projectWorkLogs } from "../src/work-log.ts";

const event = (seq: number, kind: string, at: number, payload: object) => ({ seq, at, kind, data: JSON.stringify(payload) });

function logs(events: ReturnType<typeof event>[], state = "done", viewer = "did:zu:me") {
  const task = {
    ...mergeRemoteTaskSnapshot({
      jobId: "job",
      cityDid: "did:zu:city",
      now: 1,
      appendEvents: false,
      remote: { state, steps: 1, tokens: 1, events },
    }),
    owner: "did:zu:me",
  };
  return [...projectWorkLogs(task, projectHomeTurns(task), viewer).values()];
}

const work = [
  event(1, "user", 1_000, { text: "Find the next event" }),
  event(2, "assistant", 2_000, { text: "I’ll check the calendar first.", calls: 2 }),
  event(3, "tool_call", 3_000, { callId: "a", tool: "web_search", input: { query: "Chiang Mai workshops" } }),
  event(4, "tool_call", 3_000, { callId: "b", tool: "bash", input: { command: "pol events list" } }),
  event(5, "tool_result", 4_000, { callId: "a", tool: "web_search", result: { results: [] } }),
  event(6, "tool_result", 5_000, { callId: "b", tool: "bash", result: { ok: false } }),
];

test("a finished request keeps its thoughts, steps, failures and working time", () => {
  const [log] = logs([...work, event(7, "done", 70_000, { verified: true, text: "Assembly is next." })]);
  expect(log).toMatchObject({ startedAt: 1_000, endedAt: 70_000, waitedMs: 0 });
  expect(log?.steps).toMatchObject([
    { kind: "thought", text: "I’ll check the calendar first." },
    { kind: "search", detail: "Chiang Mai workshops", state: "done" },
    { kind: "command", detail: "pol events list", state: "failed" },
  ]);
});

test("each request owns its steps and time spent waiting for a person is not counted", () => {
  const [first, second, ...rest] = logs(
    [
      ...work,
      event(7, "approval_req", 6_000, { callId: "q", tool: "post_publish", input: "{}" }),
      event(8, "approval_res", 56_000, { callId: "q", tool: "post_publish", allow: true }),
      event(9, "done", 60_000, { verified: true, text: "Done." }),
      event(10, "user", 90_000, { text: "And after that?" }),
      event(11, "tool_call", 91_000, { callId: "c", tool: "read", input: { path: "notes.md" } }),
    ],
    "running",
  );
  expect(rest).toEqual([]);
  expect(first).toMatchObject({ endedAt: 60_000, waitedMs: 50_000 });
  expect(second?.endedAt).toBeUndefined();
  expect(second?.steps).toMatchObject([{ kind: "read", detail: "notes.md", state: "running" }]);
});

test("a queued follow-up leaves the finished request finished, while a paused one stays open", () => {
  expect(logs([...work, event(7, "done", 70_000, {})], "queued")[0]?.endedAt).toBe(70_000);
  expect(logs(work, "queued")[0]?.endedAt).toBeUndefined();
});

test("replies without steps have no log, and private or other people’s details stay hidden", () => {
  expect(logs([event(1, "user", 1, { text: "Hi" }), event(2, "done", 2, { verified: true, text: "Hello" })])).toEqual([]);
  expect(
    logs([
      event(1, "user", 1, { text: "Remember this" }),
      event(2, "tool_call", 2, { callId: "m", tool: "personal_memory", input: {} }),
      event(3, "done", 3, { verified: true, text: "Saved." }),
    ]),
  ).toEqual([]);
  const other = JSON.stringify(logs([...work, event(7, "done", 8, {})], "done", "did:zu:someone"));
  expect(other).toContain("Searching the web");
  expect(other).not.toMatch(/calendar first|Chiang Mai|pol events list/);
});

test("transcribe_audio clip windows format their time range as detail", () => {
  const [log] = logs([
    event(1, "user", 1_000, { text: "Verify this quote" }),
    event(2, "tool_call", 2_000, { callId: "t1", tool: "transcribe_audio", input: { startMs: 4495000, endMs: 4555000 } }),
    event(3, "tool_result", 3_000, { callId: "t1", tool: "transcribe_audio", result: { segments: [] } }),
    event(4, "done", 4_000, { verified: true, text: "Checked." }),
  ]);
  expect(log?.steps).toMatchObject([{ kind: "read", labelKey: "Transcribing audio", detail: "74:55–75:55", state: "done" }]);
});
