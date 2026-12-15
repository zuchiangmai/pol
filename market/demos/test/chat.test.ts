import { expect, test } from "vitest";
import { projectChat } from "../src/chat.ts";
import { draftActions } from "../src/client/shared.ts";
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

test("reusable steps are never shown as a file in chat", () => {
  const base = chat("skill", 30, true);
  const visible = (bot: string, tainted?: boolean, privateTask = false) => {
    const skill = { id: "skill", bot, tainted, name: "Brief", steps: ["List events"] };
    const event = message(3, 50, "tool_result", { tool: "skill_save", result: { ok: true, skill } });
    const { turns } = projectChat({ ...base, tainted: privateTask, events: [...base.events, event] }, []);
    return JSON.stringify(turns).includes("List events");
  };
  expect(visible("pol", false)).toBe(false);
  expect(visible("pol", true)).toBe(false);
  expect(visible("pol")).toBe(false);
  expect(visible("pol", false, true)).toBe(false);
  expect(visible("content", false)).toBe(false);
});

test("the menu follows the selected edition and job, defaulting to the edited article regardless of arrival order", () => {
  const job = "garden";
  const ref = "ref";
  const picture = { cid: "image", size: 2, slide: 1, mime: "image/png", ref };
  const recap = { id: "a".repeat(32), event: "talk", from: [ref], pictures: [picture], slideCount: 1 };
  const image = { kind: "image", cid: picture.cid, slide: 1 };
  const story = {
    id: "article",
    createdAt: 3,
    kind: "post_article" as const,
    title: "Article",
    summary: "",
    blobs: [],
    body: JSON.stringify({ edition: "story", blocks: [image, { kind: "paragraph", text: "edited" }] }),
  };
  const original = {
    ...story,
    id: "original",
    title: "Talk",
    body: JSON.stringify({
      edition: "manuscript",
      verbatim: true,
      slideCount: 1,
      blocks: [image, { kind: "paragraph", timeLabel: "0:01", text: "speech" }],
    }),
  };
  for (const deliverables of [
    [story, original],
    [original, story],
  ]) {
    const task = { ...chat(job, 1, true), events: [message(1, 1, "routine", { recap })], deliverables };
    expect(draftActions(task)).toMatchObject({ job, deliverable: story, post: "/post/recap/garden/story" });
    expect(draftActions(task, "original")).toMatchObject({ job, deliverable: original, post: "/post/recap/garden/manuscript" });
    expect(draftActions(task, "article")).toMatchObject({ job, deliverable: story, post: "/post/recap/garden/story" });
    expect(draftActions(task, "missing")).toBeUndefined();
  }
});

test("a replaced schedule never displays as a rejection, but an actual refusal is retained", () => {
  const task = chat("routine", 1, true);
  const approval = (callId: string, revised: boolean) => [
    message(2, 2, "approval_res", { tool: "routine_save", callId, allow: false, revised }),
    message(3, 2, "user", { text: "An hour later", inChat: true }),
    message(4, 3, "tool_result", { tool: "routine_save", callId, result: { denied: true } }),
  ];
  for (const revised of [true, false]) {
    const item = { ...task, events: [...task.events.slice(0, 1), ...approval("save", revised)] };
    const kinds = projectChat(item, []).turns.map((t) => t.kind);
    expect(kinds.filter((kind) => kind === "user")).toHaveLength(2);
    expect(kinds.includes("permission_card")).toBe(!revised);
  }
});

test("a declined memory change keeps its status without repeating private text or raw tool arguments", () => {
  const task = chat("memory", 1, true);
  const call = { tool: "personal_memory", callId: "suggestion" };
  const events = [
    ...task.events.slice(0, 1),
    message(2, 2, "tool_call", { ...call, input: { action: "save", text: "Private note", title: "Internal title" } }),
    message(3, 3, "tool_result", { ...call, result: { denied: true } }),
  ];
  const { turns } = projectChat({ ...task, events }, []);
  expect(turns.at(-1)).toMatchObject({ kind: "permission_card", status: "denied", summary: "", title: "" });
});
