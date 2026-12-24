import { expect, test } from "vitest";
import { projectAgentEvents } from "../src/agent-events.ts";
import { projectChat } from "../src/chat.ts";
import type { DemosEventItem, DemosTaskDetail } from "../src/model.ts";
import { needsRemoteHydration, parseStoredTask, serializeTask, taskEvents } from "../src/storage.ts";
import { projectHomeTurns, resolveLiveActivityStatus } from "../src/turns.ts";

const base: DemosTaskDetail = {
  job: "job",
  owner: "owner",
  bot: "demos",
  scope: "self",
  role: "general",
  state: "running",
  ask: "Which project is behind?",
  steps: 1,
  tokens: 10,
  events: [],
  plan: [],
  deliverables: [],
  checkpoints: [],
  createdAt: 0,
  updatedAt: 30,
};
const event = (seq: number, kind: string, data: object): DemosEventItem => ({ seq, at: seq, kind, data: JSON.stringify(data) });
const user = (seq: number) => event(seq, "user", { text: base.ask, inChat: true, replyMode: "messages" });
const reply = (seq: number, visibleMessage: string, tool = "pol_message_user") =>
  event(seq, "tool_result", { tool, callId: String(seq), result: { ok: true }, visibleMessage });
const final = (seq: number, text: string) => event(seq, "assistant", { verified: true, replyMode: "messages", text });
const visible = (events: DemosEventItem[]) => projectHomeTurns({ ...base, events }).filter((turn) => turn.kind === "assistant");
const source = (seq: number) =>
  event(seq, "tool_result", { tool: "web_search", result: { results: [{ url: "https://example.org/", title: "Harbor" }] } });

test("only successful committed messages surface, never working notes, claims, failed tools or stale fallbacks", () => {
  const task = {
    ...base,
    draftText: "private stream",
    text: "fallback",
    plan: [{ title: "raw plan", status: "in_progress" as const }],
    events: [
      user(1),
      event(2, "assistant", { text: "claim", awaitingVerification: true }),
      event(3, "assistant", { text: "not verified" }),
      event(4, "assistant", { text: "working notes", calls: 1 }),
      event(5, "tool_call", { callId: "c", tool: "pol_message_user", input: { message: "not delivered" } }),
      event(6, "tool_result", { callId: "c", tool: "message_user", visibleMessage: "no", isError: true }),
      event(7, "tool_result", { tool: "message_user", result: { ok: false }, visibleMessage: "failed" }),
      reply(8, "unrelated", "read"),
      event(9, "plan", {}),
    ],
  };
  expect(projectHomeTurns(task).map((turn) => turn.kind)).toEqual(["user"]);
  expect(resolveLiveActivityStatus(task, projectHomeTurns(task)).labelText).toBeUndefined();
  expect(projectHomeTurns({ ...task, state: "done" }).map((turn) => turn.kind)).toEqual(["user"]);
  expect(projectHomeTurns({ ...task, state: "failed", events: [...task.events, reply(10, "Checking")] }).map((turn) => turn.kind)).toEqual([
    "user",
    "assistant",
    "status",
  ]);
});

test("a committed message can arrive without its call, replay in sequence, and merge into an identical verified final with its citations", () => {
  const events = taskEvents([
    user(1),
    reply(3, "B"),
    reply(2, " A ", "message_user"),
    reply(3, "B"),
    reply(4, "B"),
    source(5),
    final(6, " B "),
    event(7, "done", { verified: true, text: "B" }),
  ]);
  const { rows } = projectChat({ ...base, events, state: "done", text: "B" }, []);
  expect(rows.map(({ turn }) => (turn.kind === "assistant" ? turn.text : turn.kind))).toEqual(["user", "A", "B"]);
  expect(rows[2]?.turn).toMatchObject({ seq: 3, citations: [{ title: "Harbor" }] });
  expect(visible([reply(3, "B")]).map((turn) => turn.text)).toEqual(["B"]);
});

test("steering and requests for approval break text deduplication, while a new turn cannot inherit old citations", () => {
  const bubbles = visible([
    user(1),
    source(2),
    reply(3, "Harbor"),
    event(4, "steer", { text: "Say that again" }),
    reply(5, "Harbor"),
    event(6, "approval_req", { tool: "ask_owner", callId: "a", question: { callId: "a", prompt: "Which one?" } }),
    event(7, "approval_res", { tool: "ask_owner", callId: "a", allow: true, answer: "Harbor" }),
    final(8, "Harbor"),
    user(9),
    final(10, "Harbor"),
    event(11, "user", { text: "Return to chat" }),
    event(12, "assistant", { text: "Regular chat" }),
  ]);
  expect(bubbles.map((turn) => turn.text)).toEqual(["Harbor", "Harbor", "Harbor", "Harbor", "Regular chat"]);
  expect(bubbles[0]?.citations).toHaveLength(1);
  expect(bubbles[3]?.citations).toEqual([]);
});

test("a bounded offline cache retains messages ahead of tool noise and rehydrates missing events", () => {
  const events = [
    user(1),
    reply(2, "Checking"),
    ...Array.from({ length: 160 }, (_, i) => event(i + 3, "tool_result", { tool: "read", result: { ok: true } })),
    final(163, "Harbor"),
    event(164, "done", { verified: true }),
  ];
  const saved = parseStoredTask(base.job, serializeTask({ ...base, state: "done", events, text: "Harbor" }), "city");
  if (!saved) throw new Error("No cached task");
  expect(saved.events.length).toBeLessThanOrEqual(120);
  expect(projectHomeTurns(saved).map((turn) => (turn.kind === "assistant" ? turn.text : turn.kind))).toEqual([
    "user",
    "Checking",
    "Harbor",
  ]);
  expect(needsRemoteHydration(saved)).toBe(true);
  expect(needsRemoteHydration({ ...saved, events })).toBe(false);
});

test("the event stream follows the same visible bubbles across replay, completion, interrupts and repeated requests", () => {
  const task = { ...base, events: [user(1), reply(2, "A")], draftText: "private" };
  const first = projectAgentEvents(task);
  const content = (run: typeof first) => run.events.flatMap((e) => (e.type === "TEXT_MESSAGE_CONTENT" ? [e.delta] : []));
  expect(content(first)).toEqual(["A"]);
  expect(projectAgentEvents(task, first.cursor).events).toEqual([]);
  const paused = {
    ...task,
    events: [...task.events, reply(3, "B")],
    state: "waiting_approval",
    question: { callId: "q", prompt: "Continue?", options: [] },
  };
  const second = projectAgentEvents(paused, first.cursor);
  expect(content(second)).toEqual(["B"]);
  const done = { ...task, events: [...paused.events, final(4, "B")], state: "done", text: "stale" };
  const end = projectAgentEvents(done, second.cursor);
  expect(content(end)).toEqual([]);
  expect(end.cursor.history.map((entry) => entry.content)).toEqual(["A", "B"]);
  expect(projectAgentEvents(done, end.cursor).events).toEqual([]);
  const next = projectAgentEvents({ ...done, events: [...done.events, user(5), final(6, "B")] }, end.cursor);
  expect(content(next)).toEqual(["B"]);
  expect(projectAgentEvents({ ...task, accessError: true }, next.cursor).cursor.history).toEqual([]);
});
