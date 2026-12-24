import { expect, test } from "vitest";
import { projectChat } from "../src/chat.ts";
import { draftActions } from "../src/client/shared.ts";
import { createTurnCache } from "../src/client/turn-cache.ts";
import type { DemosEventItem, DemosTaskDetail } from "../src/model.ts";
import { eventsToEntries, withEntries } from "./test-entries.ts";

function message(seq: number, at: number, kind: string, payload: object): DemosEventItem {
  return { seq, at, kind, data: JSON.stringify(payload) };
}

function withEv(base: DemosTaskDetail, events: readonly DemosEventItem[]): DemosTaskDetail {
  return { ...base, events, entries: eventsToEntries(events) };
}

async function roundtripCache(task: DemosTaskDetail, cityDid = "city", limit = 5_000): Promise<DemosTaskDetail> {
  const cache = createTurnCache(() => task.owner || "owner");
  const {
    events: _ev,
    entries: _en,
    live: _l,
    queued: _q,
    draftText: _d,
    timing: _t,
    accessError: _a,
    eventsTruncated: _et,
    summaryOnly: _s,
    beforeEntryId: _b,
    hasMoreBefore: _h,
    revision: _r,
    ...meta
  } = task;
  const entries = task.entries ?? eventsToEntries(task.events);
  await cache.putJob({ ...meta, cityDid });
  await cache.appendEntries(cityDid, task.job, task.conversationId, entries);
  const loadedMeta = (await cache.loadJobs(cityDid)).find((j) => j.job === task.job);
  const loadedEntries = await cache.loadLatestEntries(cityDid, task.job, task.conversationId, limit);
  if (!loadedMeta) throw new Error("Missing cached job");
  const { cityDid: _c, ...rest } = loadedMeta;
  return { ...rest, entries: loadedEntries, events: [] };
}

function chat(job: string, at: number, inChat?: boolean): DemosTaskDetail {
  const events = [message(1, at, "user", { text: job, inChat }), message(2, at + 10, "done", { verified: true, text: `Answer ${job}` })];
  return {
    job,
    bot: "demos",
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
    events,
    entries: eventsToEntries(events),
  };
}

test("one Bot transcript includes only my own messages and keeps a late delivery in order", () => {
  const now = chat("new", 30, true);
  const earlier = chat("old", 10, true);
  const withLaterReply = withEv(earlier, [...earlier.events, message(3, 50, "assistant", { text: "Late reply" })]);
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
    ["old", "assistant"],
  ]);
  expect(rows.at(-1)?.turn).toMatchObject({ text: "Late reply" });
  expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
});

test("a private child reports a stop and a delivery without echoing its brief or replaying resume actions as chat", async () => {
  const parent = { ...chat("Please write and review", 1, true), scope: "self" as const, owner: "me" };
  const recap = { id: "ab".repeat(16), from: ["city~audio"], event: "city~event", reviewOnly: true, audio: "audio", pictures: [] };
  const events = [
    message(1, 3, "user", { text: "Internal brief" }),
    message(2, 3, "routine", { manual: true, parentJob: parent.job, recap }),
    message(3, 5, "error", { error: "Unavailable" }),
    message(4, 6, "user", { text: "Resume", resumeSeq: 3 }),
    message(5, 7, "user", { text: "Resume" }),
    message(6, 8, "steer", { text: "Keep the images" }),
    message(7, 9, "stopped", { reason: "Review incomplete" }),
  ];
  const child = withEv({ ...parent, job: "child", ask: "Internal brief", state: "stopped" }, events);
  const { rows } = projectChat(parent, [child]);
  expect(rows.filter(({ turn }) => turn.kind === "user").map(({ turn }) => turn)).toMatchObject([
    { text: parent.job },
    { text: "Resume", seq: 5 },
    { text: "Keep the images", isSteer: true },
  ]);
  expect(rows.filter(({ turn }) => turn.kind === "status").map(({ turn }) => turn)).toMatchObject([{ message: "Review incomplete" }]);
  const draft = { id: "d", kind: "post_article" as const, title: "Recap", body: "{}", summary: "", blobs: [], createdAt: 13 };
  const completed = withEv({ ...child, state: "done", deliverables: [draft] }, [
    ...events,
    message(8, 12, "user", { text: "Resume", resumeSeq: 7 }),
    message(9, 13, "deliverable", { id: draft.id }),
    message(10, 14, "done", { verified: true }),
  ]);
  const restored = await roundtripCache(completed);
  expect(projectChat(restored, []).turns.map((t) => t.kind)).toEqual(["routine", "user", "user", "deliverable"]);
});

test("only linked private tasks hide internal prompts, leaving the user's own words in standalone tasks", () => {
  const base = { ...chat("Standalone", 1, true), scope: "self" as const, owner: "me" };
  const first = message(1, 2, "user", { text: "Draft my article", inChat: true });
  const events = [first, message(2, 3, "routine", { manual: true, recap: {} }), message(3, 4, "user", { text: "Resume", resumeSeq: 2 })];
  expect(projectChat(withEv(base, events), []).turns.map((t) => t.kind)).toEqual(["user", "routine", "user"]);
  const wait = message(2, 3, "routine", { manual: true, parentJob: "parent", waitingFor: { status: "missing_slides" } });
  expect(projectChat(withEv(base, [first, wait]), []).turns.map((t) => t.kind)).toEqual(["routine"]);
});

test("a private delegation report is not a user message even during recovery, but its answer and approvals are shown", () => {
  const parent = { ...chat("Review when ready", 1, true), scope: "self" as const, owner: "me" };
  const report = message(3, 12, "delegation", { text: "Private review context", delegation: { job: "child", seq: 20 } });
  const started = withEv({ ...parent, ask: "Private review context", state: "running" }, [report]);
  expect(projectChat(started, []).turns).toEqual([]);
  const events = [
    ...parent.events,
    report,
    message(4, 13, "approval_res", { tool: "publish_city_archive", callId: "publish", allow: false }),
    message(5, 14, "assistant", { text: "Here's my review.", verified: true }),
    message(6, 15, "done", { text: "Here's my review.", verified: true }),
    message(7, 16, "user", { text: "delegation", delegated: true }),
  ];
  expect(projectChat(withEv(parent, events), []).turns).toMatchObject([
    { kind: "user", text: parent.job },
    { kind: "assistant", text: "Answer Review when ready" },
    { kind: "permission_card", status: "denied" },
    { kind: "assistant", text: "Here's my review." },
    { kind: "user", text: "delegation" },
  ]);
});

test("restoring a long conversation keeps a previous article ahead of the latest recap request", async () => {
  const base = chat("source", 1, true);
  const article = { id: "old", kind: "post_article" as const, createdAt: 12, title: "Old draft", summary: "", body: "{}", blobs: [] };
  const task = withEv({ ...base, updatedAt: 164, deliverables: [article] }, [
    ...base.events,
    message(3, 12, "deliverable", { id: article.id }),
    ...Array.from({ length: 130 }, (_, i) => message(i + 4, i + 13, "assistant", { text: String(i) })),
    message(134, 150, "user", { text: "New recap", inChat: true }),
    message(135, 164, "done", { verified: true, text: "Queued" }),
  ]);
  const restored = await roundtripCache(task, "city", 50);
  expect(restored.entries?.some((e) => e.kind === "deliverable")).toBe(false);
  for (const detail of [task, restored]) {
    const { rows } = projectChat(detail, []);
    expect(rows.filter((row) => row.turn.kind === "deliverable").map((row) => row.order)).toEqual([12]);
    expect(rows.at(-1)?.turn).toMatchObject({ kind: "assistant", text: "Queued" });
  }
});

test("old installations still open one Bot without attaching unverified histories or a shared city job", () => {
  const old = chat("old", 10);
  expect(projectChat(old, [old, chat("other", 30)]).rows.map((r) => r.task.job)).toEqual(["old", "old"]);
  expect(projectChat(chat("foreign", 40, false), [old]).rows).toEqual([]);
});

test("the offline window retains committed entries during a long tool run", async () => {
  const first = chat("source", 1, true);
  const events = [
    ...first.events,
    message(4, 16, "user", { text: "Continue my draft", inChat: true }),
    ...Array.from({ length: 175 }, (_, i) => message(i + 5, i + 17, "tool_call", { tool: "read" })),
    message(180, 201, "stopped", { reason: "stopped by user" }),
  ];
  const saved = await roundtripCache(withEv({ ...first, state: "stopped" }, events));
  expect(saved.entries?.some((e) => e.entryId === 4)).toBe(true);
  expect(saved.entries?.at(-1)?.entryId).toBe(180);
});

test("the offline window keeps the last human prompt even when a delegation wakes a long run", async () => {
  const parent = { ...chat("Original task", 1, true), scope: "self" as const, owner: "me" };
  const events = [
    ...parent.events,
    message(3, 13, "user", { text: "Check the details when ready", inChat: true }),
    message(4, 14, "delegation", { delegation: { job: "child", seq: 7 }, text: "Private report" }),
    ...Array.from({ length: 155 }, (_, i) => message(i + 5, i + 15, "assistant", { text: "Thinking", calls: 1 })),
  ];
  const cached = await roundtripCache(withEv({ ...parent, state: "running" }, events));
  expect(projectChat(cached, []).turns.at(-1)).toMatchObject({ kind: "user", text: "Check the details when ready" });
  const child = withEv({ ...parent, job: "child", state: "running" }, [
    message(1, 3, "user", { text: "Internal brief" }),
    message(2, 4, "routine", { manual: true, followUp: true, parentJob: parent.job }),
    ...events.slice(4),
  ]);
  const restored = await roundtripCache(child);
  expect(projectChat(restored, []).turns.map((t) => t.kind)).toEqual(["routine"]);
});

test("a cached shared list entry does not synthesize the current person's chat on cold start", () => {
  const summary: DemosTaskDetail = {
    ...chat("unverified", 10),
    events: [],
    entries: [],
    ask: "A shared entry",
    state: "stopped",
    summaryOnly: true,
  };
  expect(projectChat(summary, []).rows).toEqual([]);
});

test("reusable steps are never shown as a file in chat", () => {
  const base = chat("skill", 30, true);
  const visible = (bot: string) => {
    const skill = { id: "skill", bot, name: "Brief", steps: ["List events"] };
    const event = message(3, 50, "tool_result", { tool: "skill_save", result: { ok: true, skill } });
    const { turns } = projectChat(withEv({ ...base, bot }, [...base.events, event]), []);
    return JSON.stringify(turns).includes("List events");
  };
  expect(visible("demos")).toBe(false);
  expect(visible("content")).toBe(false);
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
    const task = withEv({ ...chat(job, 1, true), deliverables }, [message(1, 1, "routine", { recap })]);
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
    const item = withEv(task, [...task.events.slice(0, 1), ...approval("save", revised)]);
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
  const { turns } = projectChat(withEv(task, events), []);
  expect(turns.at(-1)).toMatchObject({ kind: "permission_card", status: "denied", summary: "", title: "" });
});

test("a verified connection shares one receipt with its tool result and never mistakes an ordinary reply for access", () => {
  const task = chat("access", 1, true);
  const tool = "ask_owner";
  const signalCallId = "connect";
  const input = { prompt: "Connect apps", options: [], waitForApps: ["archive", "post"] };
  const ready = { apps: input.waitForApps, files: [] };
  const ask = (callId: string, answer: string, extra: object = {}, baseSeq = 2) => [
    message(baseSeq, baseSeq, "tool_call", { tool, callId: signalCallId, input }),
    message(baseSeq + 1, baseSeq + 1, "approval_req", {
      tool,
      callId,
      signalCallId,
      question: { callId, prompt: input.prompt },
      input: JSON.stringify(input),
    }),
    message(baseSeq + 2, baseSeq + 2, "approval_res", { tool, callId, allow: true, answer, ...extra }),
    message(baseSeq + 3, baseSeq + 3, "tool_result", { tool, callId: signalCallId, result: { answered: true, answer } }),
  ];
  const events = [
    ...task.events.slice(0, 1),
    ...ask("inputs-1", "Connected apps: archive, post. No action was approved.", {}, 2),
    ...ask("inputs-2", "Use the local file instead", {}, 6),
    ...ask("inputs-3", "Access restored", { ready }, 10),
  ];
  expect(projectChat(withEv(task, events), []).turns).toMatchObject([
    { kind: "user" },
    { kind: "ask_card", callId: "inputs-1", ready },
    { kind: "ask_card", callId: "inputs-2", answer: "Use the local file instead" },
    { kind: "ask_card", callId: "inputs-3", ready },
  ]);
  expect(projectChat(withEv(task, events), []).turns[2]).not.toHaveProperty("ready");
  const blocked = (seq: number, app: string) =>
    message(seq, seq, "tool_result", {
      callId: app,
      tool: "propose_actions",
      result: { error: `plugin ${app} is not granted to this Demos bot` },
    });
  const mixed = [
    ...events.slice(0, 1),
    blocked(2, "archive"),
    blocked(3, "spaces"),
    ...ask("inputs-1", "Connected apps: archive, post. No action was approved.", {}, 4),
    ...ask("inputs-2", "Use the local file instead", {}, 8),
    ...ask("inputs-3", "Access restored", { ready }, 12),
  ];
  const connectors = projectChat(withEv(task, mixed), []).rows.filter(({ turn }) => turn.kind === "permission_card");
  expect(connectors.map((row) => row.turn)).toMatchObject([{ app: "spaces" }]);
});

test("cached access requests show one receipt for verified files and apps, and none when skipped", async () => {
  const task: DemosTaskDetail = { ...chat("transcribe", 1, true), scope: "self", owner: "did:zu:owner" };
  const tool = "ask_owner";
  const callId = "inputs-transcribe";
  const signalCallId = "request-transcript";
  const question = { callId, prompt: "Read the transcript.", options: [] };
  const ready = { apps: ["archive"], files: ["Notes.txt"] };
  const input = JSON.stringify({ prompt: question.prompt, options: [], waitForApps: ready.apps, waitForFiles: ready.files, uploads: {} });
  const request = message(2, 2, "approval_req", { tool, callId, signalCallId, question, input });
  const replay = async (...results: DemosEventItem[]) => {
    const events = [...task.events.slice(0, 1), request, ...results];
    const stored = await roundtripCache(withEv(task, events), "did:zu:city");
    return projectChat(stored, []).turns;
  };
  const answer = 'Connected apps: archive. "Notes.txt" is available at /workspace/uploads/Notes.txt. No action was approved.';
  const decision = message(3, 3, "approval_res", { tool, callId, approver: task.owner, allow: true, answer, ready });
  const result = message(4, 4, "tool_result", { tool, callId: signalCallId, result: { answered: true, answer } });
  expect(await replay(decision, result)).toMatchObject([{ kind: "user" }, { kind: "ask_card", callId, ready }]);
  const skipped = await replay(message(3, 3, "approval_res", { tool, callId, allow: false, skipped: true }));
  expect(skipped).toMatchObject([{ kind: "user" }, { kind: "ask_card", callId, skipped: true }]);
  expect(skipped[1]).not.toHaveProperty("ready");
});

test("only a confirmed city write replaces its approval with a published receipt", () => {
  const task = chat("publish", 1, true);
  const call = { tool: "publish_city_notice", callId: "notice" };
  const input = { title: "Meeting", text: "Meet at noon." };
  const record = { type: "notice/post", key: "meeting" };
  const events = [
    ...task.events.slice(0, 1),
    message(2, 2, "tool_call", { ...call, input }),
    message(3, 3, "approval_res", { ...call, allow: true }),
  ];
  const approved = projectChat(withEv({ ...task, state: "running" }, events), []).turns;
  expect(approved.at(-1)).toMatchObject({ kind: "permission_card", status: "approved" });
  expect(approved.at(-1)).not.toHaveProperty("record");
  const text = "Published.";
  const written = [
    ...events,
    message(4, 4, "tool_result", { ...call, result: { published: true, ...record, cid: "record" } }),
    message(5, 5, "tool_result", { ...call, isError: true, result: { error: "Tool was aborted" } }),
    message(6, 6, "assistant", { text, verified: true }),
    message(7, 7, "done", { verified: true }),
  ];
  expect(projectChat(withEv({ ...task, text }, written), []).turns).toMatchObject([
    { kind: "user" },
    { kind: "permission_card", status: "published", title: input.title, summary: input.text, record },
  ]);
});

test("a refused publication has no contradictory warning and never masks an actual failure", () => {
  const task = chat("publish", 1, true);
  const call = { tool: "publish_city_archive", callId: "archive" };
  const stopReason = "Publication was not confirmed. Check the destination before trying again.";
  const project = (allow: boolean, reason = stopReason) => {
    const events = [
      ...task.events.slice(0, 1),
      message(2, 2, "tool_call", { ...call, input: { title: "Meeting", desc: "Agenda" } }),
      message(3, 3, "approval_res", { ...call, allow }),
      message(4, 4, "tool_result", { ...call, result: { published: false, denied: true } }),
      message(5, 5, "stopped", { reason }),
    ];
    return projectChat(withEv({ ...task, state: "stopped", stopReason: reason }, events), []).turns;
  };
  expect(project(false)).toMatchObject([{ kind: "user" }, { kind: "permission_card", status: "denied", summary: "Agenda" }]);
  expect(project(false, "Publication declined.")).toMatchObject(project(false));
  expect(project(true)).toMatchObject([{ kind: "user" }, { kind: "permission_card", status: "unconfirmed" }, { kind: "status" }]);
  expect(project(false, "Task interrupted").at(-1)).toMatchObject({ kind: "status", message: "Task interrupted" });
});

test("a completed memory edit only exposes its result and recall stays silent", () => {
  const task = chat("memory", 1, true);
  const events = [
    ...task.events.slice(0, 1),
    ...["recall", "save", "forget"].flatMap((action, index) => {
      const call = { tool: "personal_memory", callId: action };
      return [
        message(2 + index * 2, 2, "tool_call", { ...call, input: { action, text: "Private note" } }),
        message(3 + index * 2, 3, "tool_result", { ...call, result: { ok: true, action } }),
      ];
    }),
  ];
  expect(projectChat(withEv(task, events), []).turns).toMatchObject([
    { kind: "user" },
    { kind: "permission_card", status: "saved", summary: "", title: "" },
    { kind: "permission_card", status: "removed", summary: "", title: "" },
  ]);
});

test("offline history discards non-positive entryIds and deduplicates by positive sequence only", async () => {
  const task = chat("saved", 10, true);
  const user = { entryId: 4, kind: "user", at: 20, text: "saved", data: JSON.stringify({ text: "saved", inChat: true }) };
  const invalid = { entryId: -1, kind: "user", at: 12, text: "not accepted", data: JSON.stringify({ text: "not accepted" }) };
  const cache = createTurnCache(() => task.owner);
  await cache.appendEntries("city", task.job, 1, [user, invalid, ...(task.entries ?? []), user]);
  const loaded = await cache.loadLatestEntries("city", task.job, 1, 50);
  expect(loaded.map((e) => e.entryId)).toEqual([1, 2, 4]);
  expect(projectChat({ ...task, entries: loaded }, []).rows.filter(({ turn }) => turn.kind === "user")).toHaveLength(2);
});

test("only confirmed personal collaborators appear once, without duplicating child messages or links", () => {
  const base = chat("Review", 10, true);
  const reply = {
    tool: "subagents",
    callId: "a",
    result: {
      results: [
        { bot: "reader", name: "Reader", status: "completed", result: "private findings https://example.org/" },
        { bot: "reviewer", name: "Reviewer", status: "failed" },
        { bot: "editor", name: "Editor", status: "skipped" },
      ],
    },
  };
  const current = withEv({ ...base, scope: "self" as const, owner: "me" }, [
    message(1, 10, "user", { text: "@Reader", inChat: true }),
    message(2, 11, "tool_call", {
      tool: "subagents",
      callId: "a",
      input: { botIds: ["reader", "reviewer", "editor"], mode: "chain", tasks: ["Read", "Review {previous}", "Edit"] },
    }),
    message(3, 12, "tool_result", reply),
    message(4, 13, "tool_result", reply),
    message(5, 14, "tool_result", {
      tool: "subagents",
      callId: "b",
      result: { results: [{ status: "completed", result: "anonymous" }] },
    }),
    message(6, 15, "done", { verified: true, text: "One summary." }),
  ]);
  const { turns } = projectChat(current, []);
  expect(turns.map((t) => t.kind)).toEqual(["user", "collaboration", "assistant"]);
  expect(turns[1]).toMatchObject({
    participants: [
      { name: "Reader", status: "completed" },
      { name: "Reviewer", status: "failed" },
      { name: "Editor", status: "skipped" },
    ],
  });
  expect(JSON.stringify(turns)).not.toMatch(/private findings|example.org|anonymous/);
  const group = turns[1];
  if (group?.kind !== "collaboration") throw Error("No report");
  const viewer = { owner: "me", bot: "demos" };
  const replay = (ids: string[], isError = false) =>
    projectChat(
      withEv(current, [
        message(1, 10, "user", { text: "@Reader", inChat: true }),
        ...[2, 4].flatMap((seq) => [
          message(seq, 10 + seq, "tool_call", {
            tool: "subagents",
            callId: "a",
            input: { botIds: ids, mode: "chain", tasks: ["Read", "Review", "Edit"] },
          }),
          message(seq + 1, 11 + seq, "tool_result", { ...reply, isError }),
        ]),
      ]),
      [],
    ).turns.filter((item) => item.kind === "collaboration");
  const ids = ["reader", "reviewer", "editor"];
  expect(replay(ids)).toHaveLength(1);
  expect(replay(ids)[0]?.read("reviewer", viewer)?.request).toBe("Review\n\nPrevious result:\nprivate findings https://example.org/");
  expect(replay(["other", "reviewer", "editor"])).toHaveLength(0);
  expect(replay(ids, true)).toHaveLength(0);
  expect(group.read("reader", viewer)).toEqual({ request: "Read", answer: "private findings https://example.org/" });
  expect(group.read("reviewer", viewer)?.request).toBe("Review private findings https://example.org/");
  expect(group.read("editor", viewer)).toBeUndefined();
  expect(group.read("reader", { ...viewer, bot: "other" })).toBeUndefined();
  expect(group.read("reader", { ...viewer, owner: "other" })).toBeUndefined();
  expect(projectChat({ ...current, scope: "city" }, []).turns.some((t) => t.kind === "collaboration")).toBe(false);
});

test("a grouped question replays edited answers once and keeps a free-text reply intact", () => {
  const task = chat("steps", 1, true);
  const steps = [
    { prompt: "When?", options: ["Sat", "Sun"] },
    { prompt: "Where?", options: ["Hall", "Park"] },
  ];
  const tool = "ask_owner",
    callId = "owner-q";
  const input = JSON.stringify({ prompt: "Reading club", steps });
  const question = { callId, prompt: "Reading club", options: [] };
  const replay = (answer: string) =>
    projectChat(
      withEv(task, [
        ...task.events.slice(0, 1),
        message(2, 2, "approval_req", { tool, callId, question, input }),
        message(3, 3, "question", question),
        message(4, 4, "approval_res", { tool, callId, allow: true, answer }),
        message(5, 5, "tool_result", { tool, callId, result: { answer } }),
      ]),
      [],
    ).turns;
  expect(replay("When? Sun\nWhere? Window seat")).toMatchObject([
    { kind: "user" },
    {
      kind: "ask_card",
      responses: [
        { prompt: "When?", answer: "Sun" },
        { prompt: "Where?", answer: "Window seat" },
      ],
    },
  ]);
  const free = replay("Let's decide tomorrow.");
  expect(free[1]).toMatchObject({ kind: "ask_card", answer: "Let's decide tomorrow." });
  expect(free[1]).not.toHaveProperty("responses");
});

function handoff(seq: number, job: string, bot: string, name: string): [DemosEventItem, DemosEventItem] {
  const callId = "shared-call";
  const tool = "subagents";
  return [
    message(seq, seq, "tool_call", {
      tool,
      callId,
      input: { mode: "parallel", tasks: [`Ask ${name}`], background: true },
    }),
    message(seq + 1, seq + 1, "tool_result", { tool, callId, result: { job, queued: true, participants: [{ bot, name }] } }),
  ];
}

test("a failed summary leaves the bound reply readable without promoting unrelated prior replies", () => {
  const events = [
    message(1, 1, "user", { text: "Ask Reader", inChat: true }),
    ...handoff(2, "child", "reader", "Reader"),
    message(4, 4, "done", { text: "Reading in progress.", verified: true }),
    message(5, 5, "delegation", {
      text: "Private handoff",
      delegation: { job: "child", seq: 5 },
      peers: {
        callId: "shared-call",
        mode: "parallel",
        results: [{ bot: "reader", name: "Reader", status: "completed", result: "Read A" }],
      },
    }),
    message(6, 6, "error", { text: "Model unavailable" }),
  ];
  const display = (items: DemosEventItem[]) =>
    projectChat(withEv({ ...chat("parent", 1, true), scope: "self", owner: "me", state: "failed" }, items), []).turns.find(
      (turn) => turn.kind === "collaboration",
    );
  const failed = display(events);
  expect(failed?.unsummarized).toBe(true);
  expect(failed?.read("reader", { owner: "me", bot: "demos" })?.answer).toBe("Read A");
  expect(failed?.read("reader", { owner: "other", bot: "demos" })).toBeUndefined();
  expect(display([...events, message(7, 7, "user", { text: "A different request" })])?.unsummarized).toBeUndefined();
});

test("a stopped chat clears its old handoff while a new request can reuse the same call and clock", () => {
  const active = { ...chat("parent", 1, true), scope: "self" as const, owner: "me" };
  const events = [
    message(1, 1, "user", { text: "Ask Reader", inChat: true }),
    ...handoff(2, "first", "reader", "Reader"),
    message(4, 4, "stopped", { reason: "stopped by user" }),
    message(5, 4, "user", { text: "Ask Reader" }),
    ...handoff(6, "next", "reader", "Reader"),
    message(8, 8, "delegation", {
      delegation: { job: "first", seq: 7 },
      peers: { callId: "shared-call", mode: "parallel", results: [{ bot: "reader", name: "Reader", status: "completed", result: "Old" }] },
    }),
  ];
  const visible = projectChat(withEv(active, events), []).turns.filter((turn) => turn.kind === "collaboration");
  expect(visible.map((turn) => turn.child)).toEqual(["next"]);
});

test("offline history keeps a cancelled handoff closed without hiding its replacement in the same tick", async () => {
  const parent = { ...chat("parent", 1, true), scope: "self" as const, owner: "me" };
  const request = (seq: number, child: string) => {
    const [call, queued] = handoff(seq + 1, child, "reader", "Reader");
    return [
      message(seq, 1, "user", { text: "Ask Reader", inChat: true }),
      { ...call, at: 1 },
      message(seq + 2, 1, "delegation", { child }),
      { ...queued, seq: seq + 3, at: 1 },
    ];
  };
  const events = [
    ...request(1, "old"),
    message(5, 1, "stopped", { reason: "stopped by user" }),
    ...request(6, "new"),
    message(10, 1, "done", { text: "Sent.", verified: true }),
    ...Array.from({ length: 65 }, (_, i) => [
      message(11 + 2 * i, 2 + i, "user", { text: "Next", inChat: true }),
      message(12 + 2 * i, 2 + i, "done", { text: "Ready.", verified: true }),
    ]).flat(),
  ];
  const full = withEv(parent, events);
  const restored = await roundtripCache(full);
  const jobs = (task: DemosTaskDetail | undefined) =>
    projectChat(task, [])
      .turns.filter((turn) => turn.kind === "collaboration")
      .map((turn) => turn.child);
  expect(jobs(full)).toEqual(["new"]);
  expect(jobs(restored)).toEqual(["new"]);
});

test("concurrent background work follows each job across new turns and replies once in completion order", () => {
  const active = { ...chat("parent", 1, true), scope: "self" as const, owner: "me" };
  const work = [
    message(1, 1, "user", { text: "Hand off reading", inChat: true }),
    ...handoff(2, "child-a", "reader", "Reader"),
    message(4, 4, "done", { text: "Reading in progress.", verified: true }),
    message(5, 5, "user", { text: "Request a review" }),
    ...handoff(6, "child-b", "reviewer", "Reviewer"),
    message(8, 8, "done", { text: "Review in progress.", verified: true }),
  ];
  const finish = (seq: number, job: string, bot: string, name: string) =>
    message(seq, seq, "delegation", {
      text: "Private handoff",
      delegation: { job, seq: 12 },
      peers: { callId: "shared-call", mode: "parallel", results: [{ bot, name, status: "completed", result: `Notes by ${name}` }] },
    });
  const viewer = { owner: "me", bot: "demos" };
  const display = (events: DemosEventItem[]) => projectChat(withEv(active, events), []).turns;
  const waiting = display(work).filter((t) => t.kind === "collaboration");
  expect(waiting.map((t) => t.participants[0])).toMatchObject([
    { name: "Reader", status: "working" },
    { name: "Reviewer", status: "working" },
  ]);
  expect(waiting.map((turn) => turn.child)).toEqual(["child-a", "child-b"]);
  expect(waiting[0]?.read("reader", viewer)).toEqual({ request: "Ask Reader", answer: "" });
  expect(waiting[1]?.read("reader", viewer)).toBeUndefined();
  expect(waiting[0]?.visible({ ...viewer, owner: "other" })).toBe(false);
  expect(waiting[0]?.visible({ ...viewer, bot: "other" })).toBe(false);
  expect(waiting[0]?.read("reader", { ...viewer, bot: "other" })).toBeUndefined();

  const failed = [...work, finish(9, "child-b", "reviewer", "Reviewer"), message(10, 10, "error", { word: "busy" })];
  const receipts = (events: DemosEventItem[]) =>
    projectChat(withEv({ ...active, state: "failed" }, events), []).turns.filter((turn) => turn.kind === "collaboration");
  expect(receipts(failed).filter((turn) => turn.unsummarized)).toHaveLength(1);
  expect(
    receipts(failed)
      .find((turn) => turn.unsummarized)
      ?.read("reviewer", viewer)?.answer,
  ).toBe("Notes by Reviewer");
  expect(receipts([...failed, message(11, 11, "user", { text: "Next" })]).some((turn) => turn.unsummarized)).toBe(false);
  const reviewed = [
    ...work,
    finish(9, "child-b", "reviewer", "Reviewer"),
    message(10, 10, "done", { text: "Review done.", verified: true }),
  ];
  expect(
    display(reviewed)
      .filter((t) => t.kind === "collaboration")
      .map((t) => t.participants[0]),
  ).toMatchObject([
    { name: "Reader", status: "working" },
    { name: "Reviewer", status: "completed" },
  ]);
  const turns = display([
    ...reviewed,
    finish(11, "child-a", "reader", "Reader"),
    finish(12, "child-a", "reader", "Reader"),
    message(13, 13, "done", { text: "Reading done.", verified: true }),
  ]);
  expect(turns.map((t) => t.kind)).toEqual([
    "user",
    "assistant",
    "user",
    "assistant",
    "collaboration",
    "assistant",
    "collaboration",
    "assistant",
  ]);
  const final = turns.filter((t) => t.kind === "collaboration");
  expect(final[0]?.read("reviewer", viewer)).toEqual({ request: "Ask Reviewer", answer: "Notes by Reviewer" });
  expect(final[1]?.read("reader", viewer)).toEqual({ request: "Ask Reader", answer: "Notes by Reader" });
  expect(JSON.stringify(turns)).not.toMatch(/Notes by|Private handoff|child-[ab]|shared-call/);
});

test("only the matching personal background handoff can reveal details, and a bare terminal event clears its wait", () => {
  const active = { ...chat("parent", 1, true), scope: "self" as const, owner: "me" };
  const work = [message(1, 1, "user", { text: "Hand off reading", inChat: true }), ...handoff(2, "child", "reader", "Reader")];
  const report = { text: "Internal", delegation: { job: "child", seq: 10 } };
  const result = { bot: "reader", name: "Reader", status: "completed", result: "Private" };
  const peers = { callId: "shared-call", mode: "parallel", results: [result] };
  const receipts = (events: DemosEventItem[]) => projectChat(withEv(active, events), []).turns.filter((t) => t.kind === "collaboration");
  for (const data of [
    report,
    { ...report, peers: { ...peers, callId: "other" } },
    { ...report, peers: { ...peers, results: [{ ...result, bot: "other" }] } },
  ])
    expect(receipts([...work, message(4, 4, "delegation", data)])).toEqual([]);
  expect(receipts([message(1, 1, "delegation", { ...report, peers })])).toEqual([]);
  expect(projectChat(withEv({ ...active, scope: "city" }, work), []).turns.some((t) => t.kind === "collaboration")).toBe(false);
});

test("offline history preserves an active chain, its child link, and the report without replaying the internal job", async () => {
  const parent = { ...chat("parent", 1, true), owner: "me", scope: "self" as const };
  const participants = [
    { bot: "reader", name: "Reader" },
    { bot: "editor", name: "Editor" },
  ];
  const tool = "subagents";
  const callId = "work";
  const input = { mode: "chain", background: true, tasks: ["Read", "Edit {previous}"], botIds: ["reader", "editor"] };
  const job = "child";
  const work = [
    message(1, 1, "user", { text: "Prepare the draft", inChat: true }),
    message(2, 2, "tool_call", { tool, callId, input }),
    message(3, 3, "delegation", { child: job }),
    message(4, 4, "tool_result", { tool, callId, result: { queued: true, job, participants } }),
  ];
  const offline = async (end: DemosEventItem[]) => {
    const events = [
      ...work,
      ...end,
      ...Array.from({ length: 155 }, (_, i) => message(i + 7, i + 7, "assistant", { text: "Thinking", calls: 1 })),
    ];
    const cached = await roundtripCache(withEv(parent, events));
    expect(cached.entries?.some((e) => e.entryId === 3)).toBe(true);
    const turns = projectChat(cached, []).turns.filter((t) => t.kind === "collaboration");
    expect(turns).toHaveLength(1);
    return turns[0];
  };
  const viewer = { owner: "me", bot: "demos" };
  const pending = await offline([]);
  expect(pending?.participants.map((p) => p.status)).toEqual(["working", "waiting"]);
  expect(pending?.read("editor", viewer)).toEqual({ request: "Edit", answer: "" });
  const results = participants.map((item) => ({ ...item, status: "completed", result: item.name }));
  const complete = await offline([message(5, 5, "delegation", { delegation: { job, seq: 3 }, peers: { callId, mode: "chain", results } })]);
  expect(complete?.id).toBe(pending?.id);
  expect(complete?.read("editor", viewer)).toEqual({ request: "Edit Reader", answer: "Editor" });
  const internal = [
    message(1, 1, "routine", { manual: true, followUp: true, parentJob: parent.job, peerWork: input }),
    message(2, 2, "done", { text: "Internal report", verified: true }),
  ];
  expect(projectChat(withEv({ ...parent, job }, internal), []).turns).toEqual([]);
});

test("a confirmed city commission survives a long transcript without trusting a cached result link", async () => {
  const id = "ad".repeat(32);
  const personal = { ...chat("job", 1, true), scope: "self" as const, owner: "me" };
  const receipt = { id, job: "job", service: "translation", language: "th", status: "completed", href: "//invalid", updatedAt: 2 };
  const result = (seq: number, tool: string, data: object) =>
    message(seq, seq, "tool_result", { tool, callId: "call", result: { receipt: data } });
  const task = withEv(personal, [
    ...personal.events,
    result(3, "archive_translate", receipt),
    result(4, "pol_archive_translate", receipt),
    result(5, "other", { ...receipt, id: "bc".repeat(32) }),
    result(6, "archive_translate", { ...receipt, id: "cd".repeat(32), job: "other" }),
    ...Array.from({ length: 900 }, (_, i) => message(i + 7, i + 7, "tool_result", { tool: "unrelated" })),
  ]);
  const restored = await roundtripCache(task);
  const receipts = (t: DemosTaskDetail | undefined) => projectChat(t, []).turns.filter((r) => r.kind === "service");
  expect(receipts(restored)).toEqual([{ id: `receipt-${id}`, kind: "service", ticket: id, at: 3, seq: 3 }]);
  expect(receipts({ ...task, scope: "city" })).toEqual([]);
  expect(receipts({ ...task, accessError: true })).toEqual([]);
  expect(receipts(withEv(task, task.events.slice(1)))).toEqual([]);
  expect(receipts(withEv(task, [message(1, 1, "user", { text: "No", inChat: false }), ...task.events.slice(1)]))).toEqual([]);
  expect(
    receipts(
      withEv(task, [message(1, 1, "routine", { manual: true, parentJob: "parent" }), ...task.events.map((e, i) => ({ ...e, seq: i + 2 }))]),
    ),
  ).toEqual([]);

  const trId = "ef".repeat(32);
  const trReceipt = { id: trId, job: "job", service: "transcription", language: "auto", status: "queued", href: "", updatedAt: 3 };
  const trTask = withEv(personal, [
    ...personal.events,
    result(3, "archive_transcribe", trReceipt),
    result(4, "pol_archive_transcribe", trReceipt),
    ...Array.from({ length: 900 }, (_, i) => message(i + 5, i + 5, "tool_result", { tool: "unrelated" })),
  ]);
  const restoredTr = await roundtripCache(trTask);
  expect(receipts(restoredTr)).toEqual([{ id: `receipt-${trId}`, kind: "service", ticket: trId, at: 3, seq: 3 }]);
});
