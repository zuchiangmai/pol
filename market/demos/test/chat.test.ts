import { expect, test } from "vitest";
import { projectChat } from "../src/chat.ts";
import { hasPendingHandoff } from "../src/handoffs.ts";
import type { DemosEventItem, DemosTaskDetail } from "../src/model.ts";
import { parseStoredTask, serializeTask } from "../src/storage.ts";

function message(seq: number, at: number, kind: string, payload: object): DemosEventItem {
  return { seq, at, kind, data: JSON.stringify(payload) };
}

function chat(job: string, at: number, inChat?: boolean): DemosTaskDetail {
  return {
    job,
    bot: "pol",
    scope: "city",
    role: "general",
    owner: "city",
    state: "done",
    steps: 1,
    tokens: 12,
    ask: job,
    plan: [],
    deliverables: [],
    checkpoints: [],
    createdAt: at,
    updatedAt: at + 10,
    events: [message(1, at, "user", { text: job, inChat }), message(2, at + 10, "done", { verified: true, text: `Answer ${job}` })],
  };
}

test("one Bot transcript includes only my own messages and keeps a late delivery in order", () => {
  const now = chat("new", 30, true);
  const earlier = chat("old", 10, true);
  const route = { fromJob: "old", toJob: "x", fromBot: "pol", toBot: "content" };
  const withLaterReply = {
    ...earlier,
    events: [
      ...earlier.events,
      message(3, 21, "handoff", { ...route, phase: "sent", state: "running" }),
      message(4, 50, "handoff", { ...route, phase: "result", handoffSeq: 3, summary: "Late reply", state: "done" }),
    ],
  };
  const rows = projectChat(now, [
    now,
    withLaterReply,
    chat("unmarked", 3),
    chat("someone", 2, false),
    { ...chat("other", 1, true), bot: "content" },
    { ...chat("city2", 4, true), owner: "another" },
  ]).rows;
  expect(rows.map((r) => [r.task.job, r.turn.kind])).toEqual([
    ["old", "user"],
    ["old", "assistant"],
    ["new", "user"],
    ["new", "assistant"],
    ["old", "handoff"],
  ]);
  expect(rows.at(-1)?.turn).toMatchObject({ summary: "Late reply" });
  expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
});

test("old installations still open one Bot without attaching unverified histories or a shared city job", () => {
  const old = chat("old", 10);
  expect(projectChat(old, [old, chat("other", 30)]).rows.map((r) => r.task.job)).toEqual(["old", "old"]);
  expect(projectChat(chat("foreign", 40, false), [old]).rows).toEqual([]);
});

test("the offline window retains an unanswered handoff and the latest prompt during a long tool run", () => {
  const first = chat("source", 1, true);
  const events = [
    ...first.events,
    message(3, 15, "handoff", { fromJob: "source", toJob: "x", fromBot: "pol", toBot: "content", phase: "sent", state: "running" }),
    message(4, 16, "user", { text: "Continue my draft", inChat: true }),
    ...Array.from({ length: 175 }, (_, i) => message(i + 5, i + 17, "tool_call", { tool: "read" })),
    message(180, 201, "stopped", { reason: "stopped by user" }),
  ];
  const saved = parseStoredTask(first.job, serializeTask({ ...first, state: "stopped", events }), "city");
  expect(saved?.events.length).toBeLessThanOrEqual(120);
  expect(saved?.events.some((ev) => ev.seq === 4)).toBe(true);
  expect(hasPendingHandoff(saved?.events ?? [])).toBe(true);
  expect(saved?.events.at(-1)?.seq).toBe(180);
});

test("a cached shared list entry does not synthesize the current person's chat on cold start", () => {
  const summary = { ...chat("unverified", 10), events: [], ask: "A shared entry", state: "stopped" };
  const restored = parseStoredTask(summary.job, serializeTask(summary), "city");
  expect(restored).toBeDefined();
  expect(projectChat(restored, []).rows).toEqual([]);
});

test("only confirmed non-private skill results for this Bot offer a file", () => {
  const base = chat("skill", 30, true);
  const visible = (bot: string, tainted?: boolean, privateTask = false) => {
    const skill = { id: "skill", bot, tainted, name: "Brief", steps: ["List events"] };
    const event = message(3, 50, "tool_result", { tool: "skill_save", result: { ok: true, skill } });
    const { turns } = projectChat({ ...base, tainted: privateTask, events: [...base.events, event] }, []);
    return turns.find((turn) => turn.kind === "skill_card")?.exportable;
  };
  expect(visible("pol", false)).toBe(true);
  expect(visible("pol", true)).toBe(false);
  expect(visible("pol")).toBe(false);
  expect(visible("pol", false, true)).toBe(false);
  expect(visible("content", false)).toBe(false);
});
