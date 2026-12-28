import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import { projectChat } from "../src/chat.ts";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import type { RemoteThreadSnapshot, RemoteThreadSubscribeSnapshot } from "../src/remote.ts";
import type { DemosCtx } from "../src/studio.ts";
import { projectHomeTurns } from "../src/turns.ts";
import { type TestAgentSnapshot, threadSnapshotFromTest } from "./test-entries.ts";

type Snapshot = TestAgentSnapshot;
const owner = "did:zu:member";
const parent = { job: "chat", bot: "demos", owner, steps: 1, tokens: 5 };
const child = { ...parent, job: "writer", role: "editor", profile: "writing" } as const;
const trigger = { manual: true, followUp: true, parentJob: parent.job };
const event = (seq: number, kind: string, data: object) => ({ seq, kind, data: JSON.stringify(data), at: seq });
const request = [
  event(1, "user", { inChat: true, text: "Please write, then review the result." }),
  event(2, "tool_result", { tool: "event_materials", result: { draft: { job: child.job } } }),
  event(3, "done", { verified: true, text: "Requested." }),
];
const report = [
  event(4, "delegation", { text: "Private report", delegation: { job: child.job, seq: 3 } }),
  event(5, "done", { verified: true, text: "Here’s my review." }),
];
const brief = event(1, "user", { text: "Internal brief" });

function toSubscribeSnapshot(threadId: string, frame: Snapshot): RemoteThreadSubscribeSnapshot {
  const snap = threadSnapshotFromTest(threadId, frame);
  return {
    threadId: snap.thread.threadId,
    state: snap.thread.state,
    cursor: snap.cursor,
    messages: snap.messages,
    events: [],
    ...(snap.live ? { live: snap.live } : {}),
    thread: snap.thread,
  };
}

async function setup(initial = request, worker: string = child.job, firstEvent = brief) {
  const pages = new Map<string, RemoteThreadSnapshot>();
  const store = (frame: RemoteThreadSubscribeSnapshot) => {
    const { threadId, thread, cursor, messages, live } = frame;
    if (!thread) throw new Error("Missing thread");
    const previous = pages.get(threadId);
    const bySeq = new Map(previous?.messages.map((m) => [m.seq, m]));
    for (const message of messages) bySeq.set(message.seq, message);
    pages.set(threadId, {
      thread: { ...thread, state: frame.state },
      cursor: Math.max(Number(previous?.cursor ?? 0), Number(cursor)),
      messages: [...bySeq.values()],
      hasMoreBefore: false,
      queued: [],
      ...(live ? { live } : {}),
    });
  };
  store(toSubscribeSnapshot(worker, { ...child, job: worker, state: "running", events: [firstEvent] }));
  const readSummary = async (threadId: string, me: string): Promise<RemoteThreadSnapshot> => {
    const page = pages.get(threadId);
    if (!page || page.thread.ownerDid !== me) throw Object.assign(new Error("Denied"), { word: "deny" });
    return { ...page, messages: [], hasMoreBefore: page.messages.length > 0 };
  };
  const summary = vi.fn(readSummary);
  const reads: unknown[] = [];
  const savingParent = vi.fn(async () => {});
  const watches: {
    job: string;
    after: number;
    input: unknown;
    next: (frame: Snapshot) => void | Promise<void>;
    deliver: (snap: RemoteThreadSubscribeSnapshot) => Promise<void>;
    end: (error?: Error) => void;
    closed: boolean;
  }[] = [];
  const app = {
    ...demos,
    apply(ctx: DemosCtx) {
      const agent = ctx["svc.demos"];
      if (!agent) throw new Error("Missing service");
      demos.apply({
        ...ctx,
        data: {
          ...ctx.data,
          async write(...args) {
            if (args[0] === "demos/tasks" && args[1] === parent.job) await savingParent();
            return ctx.data.write(...args);
          },
        },
        "svc.demos": {
          ...agent,
          watch(_method, input, next, end) {
            const after =
              "afterEventSeq" in input && input.afterEventSeq !== undefined
                ? Number(input.afterEventSeq)
                : "afterSeq" in input && input.afterSeq !== undefined
                  ? Number(input.afterSeq)
                  : 0;
            const threadId = String(input.threadId);
            const deliver = async (snap: RemoteThreadSubscribeSnapshot) => {
              if (stream.closed) return;
              await (next as (snap: RemoteThreadSubscribeSnapshot) => void | Promise<void>)(snap);
              await new Promise((resolve) => setTimeout(resolve));
            };
            const push = (frame: Snapshot) => {
              const snap = toSubscribeSnapshot(threadId, frame);
              store(snap);
              return deliver(snap);
            };
            const stream = { job: threadId, after, input, next: push, deliver, end, closed: false };
            watches.push(stream);
            return () => {
              stream.closed = true;
            };
          },
        },
      });
    },
  };
  const device = start(app, {
    me: owner,
    city: "did:zu:city",
    roles: ["coordinator"],
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-send") return { threadId: parent.job, state: "running" };
        if (call === "threads-get") {
          const threadId = String(input.threadId);
          reads.push(threadId);
          if (input.limit === 0) return (await summary(threadId, device.ctx.city.source.getSnapshot().me ?? "")) as unknown as ValueMap;
          if (threadId === child.job) {
            return threadSnapshotFromTest(child.job, { ...child, state: "running", events: [firstEvent] }) as unknown as ValueMap;
          }
          if (threadId === worker) {
            return threadSnapshotFromTest(worker, {
              ...parent,
              job: worker,
              state: "running",
              events: [firstEvent],
            }) as unknown as ValueMap;
          }
          if (threadId === "another") {
            return threadSnapshotFromTest("another", {
              ...parent,
              job: "another",
              state: "done",
              events: request.slice(0, 1),
            }) as unknown as ValueMap;
          }
        }
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        return {};
      },
    },
  });
  onTestFinished(() => device.dispose());
  await device.settle();
  const model = device.model<DemosModel>("demos");
  const snapshot = () => model.sources.state.getSnapshot();
  await model.commands.dispatch.run({ bot: parent.bot, ask: "Please write, then review the result." });
  const watch = async (index: number) => {
    await vi.waitFor(() => expect(watches[index]).toBeDefined());
    const stream = watches[index];
    if (!stream) throw new Error("Missing watch");
    return stream;
  };
  const main = await watch(0);
  await main.next({ ...parent, state: "done", text: "Requested.", events: initial });
  expect(main.closed).toBe(true);
  const writer = await watch(1);
  expect(writer.job).toBe(worker);
  return { device, snapshot, writer, watches, watch, model, reads, savingParent, pages, store, summary, readSummary };
}

test("a plugin task is discovered from the dispatch event alone and replies in the original chat", async () => {
  const worker = "review";
  const { writer, watches, watch, snapshot, reads } = await setup(
    [
      event(1, "user", { text: "Check my event plan", inChat: true }),
      event(2, "tool_result", { tool: "review_plan", result: { job: "untrusted" } }),
      event(3, "delegation", { child: worker }),
      event(4, "delegation", { child: worker }),
      event(5, "done", { verified: true, text: "Started." }),
    ],
    worker,
  );
  await writer.next({
    ...parent,
    job: worker,
    state: "done",
    events: [event(2, "routine", trigger), event(3, "done", { verified: true })],
  });
  const update = await watch(2);
  expect(update).toMatchObject({ job: parent.job, after: 5 });
  await update.next({
    ...parent,
    state: "done",
    events: [
      event(6, "delegation", { text: "Private report", delegation: { job: worker, seq: 3 } }),
      event(7, "done", { verified: true, text: "Two sessions overlap." }),
    ],
  });
  expect(reads).toEqual([worker]);
  expect(watches.map((stream) => stream.job)).toEqual([parent.job, worker, parent.job]);
  expect(projectChat(snapshot().active, []).turns).toMatchObject([
    { kind: "user", text: "Check my event plan" },
    { kind: "assistant", text: "Started." },
    { kind: "assistant", text: "Two sessions overlap." },
  ]);
});

test.each(["done", "failed", "stopped", "waiting_approval"] as const)(
  "a delegated %s wakes the original chat at its cursor without switching conversations",
  async (state) => {
    const { model, watch, watches, writer, snapshot } = await setup();
    await model.commands.open.run({ job: "another" });
    expect(snapshot().active?.job).toBe("another");
    const kind = state === "failed" ? "error" : state === "waiting_approval" ? "approval_req" : state;
    await writer.next({ ...child, state, events: [event(2, "routine", trigger), event(3, kind, { verified: true })] });
    const update = await watch(2);
    expect(update).toMatchObject({ job: parent.job, after: 3 });
    await update.next({ ...parent, state: "done", text: "Here’s my review.", events: report });
    expect(update.closed).toBe(true);
    expect(snapshot().active?.job).toBe("another");
    const { rows } = projectChat(snapshot().active, snapshot().libraryTasks);
    expect(rows.filter((r) => r.task.job === parent.job).map(({ turn }) => turn.kind)).toEqual(["user", "assistant", "assistant"]);
    expect(watches).toHaveLength(3);
  },
);

test("a delegated result arriving while the parent saves its last reply resumes at that reply", async () => {
  const { writer, watch, watches, model, snapshot } = await setup();
  await writer.next({ ...child, state: "waiting_approval", events: [event(2, "routine", trigger), event(3, "approval_req", {})] });
  const previous = await watch(2);
  let deliveredChild = false;
  const unsub = model.sources.state.subscribe(() => {
    const parentTask = snapshot().libraryTasks.find((t) => t.job === parent.job);
    if (!deliveredChild && parentTask && parentTask.entries?.some((e) => e.entryId === 5)) {
      deliveredChild = true;
      void writer.next({ ...child, state: "done", events: [event(4, "done", { verified: true })] });
    }
  });
  await previous.next({ ...parent, state: "done", events: report });
  unsub();
  await vi.waitFor(() => expect(watches[3]).toMatchObject({ job: parent.job, after: 5 }));
  expect(previous.closed).toBe(true);
  const next = await watch(3);
  await next.next({
    ...parent,
    state: "done",
    text: "Complete",
    events: [event(6, "delegation", { delegation: { job: child.job, seq: 4 } }), event(7, "done", { verified: true, text: "Complete" })],
  });
  expect(snapshot().active?.text).toBe("Complete");
  expect(watches).toHaveLength(4);
});

test("one wait for missing materials does not wake the parent again for each retry", async () => {
  const { writer, watches, watch, device } = await setup();
  const waiting = { ...trigger, waitingFor: { status: "missing_slides" } };
  await writer.next({ ...child, state: "queued", events: [event(2, "routine", waiting)] });
  const update = await watch(2);
  await update.next({ ...parent, state: "done", events: report });
  for (const seq of [3, 4]) {
    await writer.next({ ...child, state: "running", events: [] });
    await writer.next({ ...child, state: "queued", events: [event(seq, "routine", waiting)] });
  }
  await device.settle();
  expect(watches).toHaveLength(3);
  await writer.next({ ...child, state: "done", events: [event(5, "done", { verified: true })] });
  expect(await watch(3)).toMatchObject({ job: parent.job, after: 5 });
});

test.each([
  { data: { ...trigger, followUp: false } },
  { data: { ...trigger, manual: false } },
  { data: { ...trigger, parentJob: child.job } },
  { data: trigger, holder: "other" },
  { data: trigger, bot: "other" },
  { data: trigger, owner: "did:zu:other" },
])("a nonmatching child cannot wake the conversation (%j)", async ({ data, ...other }) => {
  const { device, writer, watches } = await setup();
  await writer.next({ ...child, ...other, state: "done", events: [event(2, "routine", data), event(3, "done", { verified: true })] });
  await device.settle();
  expect(watches).toHaveLength(2);
});

test("a device without a watch reads the parent's new events once and keeps the result in the same conversation", async () => {
  const reads: unknown[] = [];
  const device = start(demos, {
    me: owner,
    city: "did:zu:city",
    roles: ["coordinator"],
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call !== "threads-get") return {};
        const threadId = String(input.threadId);
        const afterSeq = Number(input.afterSeq ?? 0);
        reads.push([threadId, afterSeq]);
        if (threadId === child.job) {
          return threadSnapshotFromTest(child.job, {
            ...child,
            state: "done",
            events: [brief, event(2, "routine", trigger), event(3, "done", { verified: true })],
          }) as unknown as ValueMap;
        }
        return threadSnapshotFromTest(parent.job, {
          ...parent,
          state: "done",
          events: afterSeq ? report : request,
        }) as unknown as ValueMap;
      },
    },
  });
  onTestFinished(() => device.dispose());
  await device.settle();
  const model = device.model<DemosModel>("demos");
  await model.commands.open.run({ job: parent.job });
  await device.settle();
  expect(reads).toEqual([
    [parent.job, 0],
    [child.job, 0],
    [parent.job, 3],
  ]);
  expect(model.sources.state.getSnapshot().active?.entries?.at(-1)?.entryId).toBe(5);
});

test("a background Bot follows its link and wakes the original chat without a refresh or an open child chat", async () => {
  const job = "background";
  const member = { bot: "reader", name: "Reader" };
  const callId = "read";
  const mode = "parallel";
  const tool = "subagents";
  const input = { mode, tasks: ["Check the plan"], background: true };
  const peerWork = { callId, mode, members: [{ ...member, brief: input.tasks[0] }] };
  const { writer, watch, watches, snapshot, reads } = await setup(
    [
      event(1, "user", { text: "Ask Reader to check the plan in the background", inChat: true }),
      event(2, "tool_call", { tool, callId, input }),
      event(3, "delegation", { child: job }),
      event(4, "tool_result", { tool, callId, result: { queued: true, job, participants: [member] } }),
      event(5, "done", { verified: true, text: "Requested." }),
    ],
    job,
    event(1, "routine", { ...trigger, peerWork }),
  );
  const transcript = () => projectChat(snapshot().active, snapshot().libraryTasks).rows.map((r) => r.turn);
  expect(transcript()).toMatchObject([
    { kind: "user" },
    { kind: "collaboration", participants: [{ name: "Reader", status: "working" }] },
    { kind: "assistant", text: "Requested." },
  ]);
  const answer = { ...member, status: "completed", result: "Private findings" };
  await writer.next({
    ...parent,
    job,
    state: "done",
    events: [event(2, "delegation", { peerAnswer: answer }), event(3, "done", { verified: true, text: answer.result })],
  });
  const update = await watch(2);
  expect(update).toMatchObject({ job: parent.job, after: 5 });
  await update.next({
    ...parent,
    state: "done",
    events: [
      event(6, "delegation", { text: "Private report", delegation: { job, seq: 3 }, peers: { callId, mode, results: [answer] } }),
      event(7, "done", { verified: true, text: "The plan is ready." }),
    ],
  });
  expect(reads).toEqual([job]);
  expect(watches.map((w) => w.job)).toEqual([parent.job, job, parent.job]);
  expect(snapshot().active?.job).toBe(parent.job);
  expect(transcript()).toMatchObject([
    { kind: "user" },
    { kind: "assistant", text: "Requested." },
    { kind: "collaboration", participants: [{ name: "Reader", status: "completed" }] },
    { kind: "assistant", text: "The plan is ready." },
  ]);
  expect(JSON.stringify(transcript())).not.toContain("Private");
});

test("re-subscribes to a cached non-summary queued child job when the parent snapshot references it without an active watch", async () => {
  const watches: {
    job: string;
    after: number;
    next: (frame: Snapshot) => void | Promise<void>;
    end: (error?: Error) => void;
    closed: boolean;
  }[] = [];
  const childJob = "queued_child";
  const parentEvents = [
    event(1, "user", { text: "Delegate work", inChat: true }),
    event(2, "delegation", { child: childJob }),
    event(3, "done", { verified: true, text: "Queued." }),
  ];
  const app = {
    ...demos,
    apply(ctx: DemosCtx) {
      const agent = ctx["svc.demos"];
      if (!agent) throw new Error("Missing service");
      demos.apply({
        ...ctx,
        "svc.demos": {
          ...agent,
          watch(_method, input, next, end) {
            const after =
              "afterEventSeq" in input && input.afterEventSeq !== undefined
                ? Number(input.afterEventSeq)
                : "afterSeq" in input && input.afterSeq !== undefined
                  ? Number(input.afterSeq)
                  : 0;
            const threadId = String(input.threadId);
            const push = async (frame: Snapshot) => {
              await (next as (snap: RemoteThreadSubscribeSnapshot) => void | Promise<void>)(toSubscribeSnapshot(threadId, frame));
              await new Promise((resolve) => setTimeout(resolve));
            };
            const stream = { job: threadId, after, next: push, end, closed: false };
            watches.push(stream);
            return () => {
              stream.closed = true;
            };
          },
        },
      });
    },
  };
  const device = start(app, {
    me: owner,
    city: "did:zu:city",
    roles: ["coordinator"],
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "threads-get" && input.threadId === childJob) {
          return threadSnapshotFromTest(childJob, { ...parent, job: childJob, state: "queued", events: [brief] }) as unknown as ValueMap;
        }
        if (call === "threads-get" && input.threadId === parent.job) {
          return threadSnapshotFromTest(parent.job, {
            ...parent,
            state: "done",
            text: "Queued.",
            events: parentEvents,
          }) as unknown as ValueMap;
        }
        return {};
      },
    },
  });
  onTestFinished(() => device.dispose());
  await device.settle();
  const model = device.model<DemosModel>("demos");
  await model.commands.open.run({ job: childJob });
  await vi.waitFor(() => expect(watches.some((w) => w.job === childJob)).toBe(true));
  const firstChildWatch = watches.find((w) => w.job === childJob);
  expect(firstChildWatch).toBeDefined();
  firstChildWatch?.end(Object.assign(new Error("gone"), { word: "none" }));
  await device.settle();
  await model.commands.open.run({ job: parent.job });
  await vi.waitFor(() => expect(watches.filter((w) => w.job === childJob).length).toBeGreaterThanOrEqual(2));
});

const confirmation = {
  ...parent,
  state: "done",
  text: "Complete",
  events: [event(6, "delegation", { delegation: { job: child.job, seq: 4 } }), event(7, "done", { verified: true, text: "Complete" })],
};

async function pendingReport(other = false) {
  const app = await setup(request, child.job, other ? event(1, "approval_req", { callId: "w_other" }) : brief);
  const { writer, watch, model, snapshot } = app;
  await writer.next({ ...child, state: "waiting_approval", events: [event(2, "routine", trigger), event(3, "approval_req", {})] });
  const previous = await watch(2);
  const unsub = model.sources.state.subscribe(() => {
    const chat = snapshot().libraryTasks.find((t) => t.job === parent.job);
    if (chat?.entries?.at(-1)?.entryId !== 5) return;
    unsub();
    void writer.next({ ...child, state: "done", events: [event(4, "done", { verified: true })] });
  });
  await previous.next({ ...parent, state: "done", events: report });
  const last = await watch(3);
  expect(writer.closed).toBe(true);
  expect(app.watches.map((s) => [s.job, s.after])).toEqual([
    ["chat", 0],
    ["writer", 1],
    ["chat", 3],
    ["chat", 5],
  ]);
  const task = () => snapshot().libraryTasks.find((t) => t.job === child.job);
  expect(task()).toMatchObject({ state: "waiting_approval", eventCursor: 4, pending: { callId: "w_3" } });
  return { ...app, task, last };
}

function receipt(seq: number, status = "declined", cursor = 5): RemoteThreadSubscribeSnapshot {
  const callId = seq === 1 ? "w_other" : "w_3";
  const frame = toSubscribeSnapshot(child.job, {
    ...child,
    state: "done",
    events: [event(seq, "approval_res", { callId, status, allow: status === "submitted" })],
  });
  const first = frame.messages[0];
  if (!first) throw new Error("Missing decision");
  const message = { ...first, eventSeq: cursor };
  return {
    ...frame,
    cursor,
    messages: [message],
    events: [{ type: "message.updated", threadId: child.job, seq, eventSeq: cursor, at: cursor, message }],
  };
}

test("a closed idle child with no new event stays pending without reopening its stream", async () => {
  const { last, task, watches, device, summary } = await pendingReport();
  await last.next(confirmation);
  await device.settle();
  expect(summary).toHaveBeenCalledExactlyOnceWith(child.job, owner);
  expect(watches).toHaveLength(4);
  expect(watches.every((s) => s.closed)).toBe(true);
  expect(task()).toMatchObject({ state: "waiting_approval", eventCursor: 4, pending: { callId: "w_3" } });
});

test.each([
  [3, "declined", "denied"],
  [1, "declined", "denied"],
  [3, "submitted", "approved"],
  [3, "sign_failed", "sign_failed"],
  [3, "expired", "expired"],
] as const)(
  "a late update to message %i (%s) is applied by work ID from the subscribed event, never the summary",
  async (seq, status, projected) => {
    const { last, store, task, watch, watches, device, summary } = await pendingReport(seq === 1);
    const update = receipt(seq, status);
    store(update);
    await last.next(confirmation);
    const replay = await watch(4);
    expect(summary).toHaveBeenCalledExactlyOnceWith(child.job, owner);
    expect(replay.input).toEqual({ threadId: child.job, afterEventSeq: 4, limit: 200 });
    expect(task()).toMatchObject({ eventCursor: 4, pending: { callId: "w_3" } });
    await replay.deliver(update);
    await device.settle();
    expect(replay.closed).toBe(true);
    expect(watches).toHaveLength(5);
    const current = task();
    expect(current?.entries?.at(-1)?.entryId).toBe(4);
    expect(current?.eventCursor).toBe(5);
    expect(current?.state).toBe(seq === 1 ? "waiting_approval" : "done");
    expect(current?.pending?.callId).toBe(seq === 1 ? "w_3" : undefined);
    const callId = seq === 1 ? "w_other" : "w_3";
    const entry = current?.entries?.find((e) => e.entryId === seq);
    expect(entry?.callId).toBe(callId);
    expect(JSON.parse(entry?.data ?? "{}")).toMatchObject({ status });
    expect(projectHomeTurns(current).filter((turn) => turn.kind === "permission_card")).toMatchObject([
      { id: `device-work-${callId}`, status: projected, seq },
    ]);
    expect(device.calls.map((c) => c.call).filter((name) => ["threads-send", "devices-submit", "threads-answer"].includes(name))).toEqual([
      "threads-send",
    ]);
  },
);

test.each(["running", "waiting_input", "queued", "old page", "cursor regression", "offline"])(
  "a %s summary preserves the subscription from the applied event",
  async (mode) => {
    const { summary, last, watch, task, readSummary } = await pendingReport();
    const page = await readSummary(child.job, owner);
    if (mode === "offline") summary.mockRejectedValueOnce(Object.assign(new Error("Offline"), { word: "offline" }));
    else if (mode === "old page")
      summary.mockResolvedValueOnce(threadSnapshotFromTest(child.job, { ...child, state: "running", events: [brief] }));
    else if (mode === "cursor regression") summary.mockResolvedValueOnce({ ...page, cursor: 3 });
    else if (mode === "queued")
      summary.mockResolvedValueOnce({ ...page, queued: [{ dispatchId: "next", requestId: "ask", triggerKind: "followUp", createdAt: 5 }] });
    else summary.mockResolvedValueOnce({ ...page, thread: { ...page.thread, state: mode } });
    await last.next(confirmation);
    expect(summary).toHaveBeenCalledOnce();
    const replay = await watch(4);
    expect(replay).toMatchObject({ job: child.job, after: 4 });
    await replay.deliver(receipt(3));
    expect(task()).toMatchObject({ state: "done", eventCursor: 5 });
  },
);

test.each(["deny", "botId", "threadId", "ownerDid"] as const)("a %s mismatch cannot start another read", async (reason) => {
  const { summary, last, task, device, watches, readSummary } = await pendingReport();
  if (reason === "deny") summary.mockRejectedValueOnce(Object.assign(new Error("Denied"), { word: "deny" }));
  else {
    const page = await readSummary(child.job, owner);
    summary.mockResolvedValueOnce({ ...page, thread: { ...page.thread, [reason]: "other" }, cursor: 5 });
  }
  await last.next(confirmation);
  await device.settle();
  expect(summary).toHaveBeenCalledOnce();
  expect(watches).toHaveLength(4);
  expect(task()).toMatchObject({ state: "waiting_approval", eventCursor: 4 });
});

async function delayedSummary() {
  const app = await pendingReport();
  const page = await app.readSummary(child.job, owner);
  let resolveCursor: (value: number) => void;
  const cursor = new Promise<number>((resolve) => {
    resolveCursor = resolve;
  });
  app.summary.mockImplementationOnce(async () => ({ ...page, cursor: await cursor }));
  return { ...app, finish: (value: number) => resolveCursor(value) };
}

test.each(["sign out", "switch member", "remove child", "remove parent", "dispose"])(
  "discard the outstanding summary after %s",
  async (mode) => {
    const { last, model, device, watches, summary, finish } = await delayedSummary();
    await last.next(confirmation);
    expect(last.closed).toBe(true);
    expect(summary).toHaveBeenCalledOnce();
    if (mode === "dispose") device.dispose();
    else if (mode === "sign out") device.as("");
    else if (mode === "switch member") device.as("did:zu:other", ["coordinator"]);
    else expect((await model.commands.remove.run({ job: mode === "remove child" ? child.job : parent.job })).ok).toBe(true);
    await device.settle();
    const count = device.calls.length;
    finish(5);
    await device.settle();
    expect(device.calls).toHaveLength(count);
    expect(watches).toHaveLength(4);
  },
);

test("a newer confirmation samples again while the first read is outstanding", async () => {
  const { summary, last, watch, task, store, watches, device, finish } = await delayedSummary();
  await last.next({ ...confirmation, state: "running" });
  await last.next({ ...confirmation, state: "running" });
  expect(summary).toHaveBeenCalledOnce();
  expect(watches).toHaveLength(4);
  const update = receipt(3);
  store(update);
  await last.next({ ...parent, state: "done", events: [event(8, "delegation", { delegation: { job: child.job, seq: 4 } })] });
  expect(summary).toHaveBeenCalledTimes(2);
  const replay = await watch(4);
  expect(replay.after).toBe(4);
  await replay.deliver(update);
  finish(4);
  await device.settle();
  expect(watches).toHaveLength(5);
  expect(task()).toMatchObject({ state: "done", eventCursor: 5 });
});

test("a replayed decision followed by new work cannot reinstate the old card or execute a tool", async () => {
  const { last, store, task, watch, watches, device } = await pendingReport();
  const decision = { ...receipt(3, "submitted"), state: "running" };
  store(decision);
  await last.next(confirmation);
  const replay = await watch(4);
  await replay.deliver(decision);
  await replay.deliver(decision);
  await replay.deliver(toSubscribeSnapshot(child.job, { ...child, state: "running", events: [event(3, "approval_req", {})] }));
  expect(task()).toMatchObject({ state: "running", eventCursor: 5 });
  expect(task()?.pending).toBeUndefined();
  const next = toSubscribeSnapshot(child.job, { ...child, state: "done", events: [event(5, "approval_req", { callId: "new" })] });
  const fresh = { ...next, cursor: 6, messages: next.messages.map((m) => ({ ...m, eventSeq: 6 })) };
  store(fresh);
  await replay.deliver(fresh);
  const follow = await watch(5);
  expect(follow).toMatchObject({ job: parent.job, after: 7 });
  await follow.next({ ...parent, state: "done", events: [event(8, "delegation", { delegation: { job: child.job, seq: 5 } })] });
  await device.settle();
  expect(watches).toHaveLength(6);
  expect(task()).toMatchObject({ state: "waiting_approval", pending: { callId: "new" }, eventCursor: 6 });
  expect(projectHomeTurns(task()).filter((turn) => turn.kind === "permission_card")).toMatchObject([
    { id: "device-work-w_3", status: "approved" },
  ]);
  expect(device.calls.filter(({ call }) => call === "devices-submit" || call === "threads-answer")).toHaveLength(0);
});

test("a later receipt for the remaining card resumes at the last applied event", async () => {
  const { last, store, task, watch, watches, device, model } = await pendingReport(true);
  const other = receipt(1);
  store(other);
  await last.next(confirmation);
  const replay = await watch(4);
  await replay.deliver({ ...other, messages: [] });
  expect(task()).toMatchObject({ state: "waiting_approval", pending: { callId: "w_3" }, eventCursor: 5 });
  const final = receipt(3, "declined", 6);
  store(final);
  model.wake();
  const next = await watch(5);
  expect(next).toMatchObject({ job: child.job, after: 5 });
  await next.deliver(final);
  await device.settle();
  expect(watches).toHaveLength(6);
  expect(task()).toMatchObject({ state: "done", eventCursor: 6 });
  expect(task()?.pending).toBeUndefined();
  expect(projectHomeTurns(task()).filter((turn) => turn.kind === "permission_card")).toMatchObject([
    { id: "device-work-w_other", status: "denied" },
    { id: "device-work-w_3", status: "denied" },
  ]);
});

test("a refresh during a pending check keeps its own stream and retries from the applied event", async () => {
  const { last, model, task, watch, watches, device, finish } = await delayedSummary();
  await last.next(confirmation);
  model.wake();
  const active = await watch(4);
  expect(active).toMatchObject({ job: child.job, after: 4 });
  finish(5);
  await device.settle();
  expect(watches).toHaveLength(5);
  active.end(Object.assign(new Error("Offline"), { word: "offline" }));
  const retry = await watch(5);
  expect(retry).toMatchObject({ job: child.job, after: 4 });
  await retry.deliver(receipt(3));
  await device.settle();
  expect(task()).toMatchObject({ state: "done", eventCursor: 5 });
  expect(watches.every((s) => s.closed)).toBe(true);
});

test("a historical reference does not confirm the latest result", async () => {
  const { last, watch, summary } = await pendingReport();
  await last.next({ ...parent, state: "done", events: [event(6, "delegation", { delegation: { job: child.job, seq: 3 } })] });
  expect(summary).not.toHaveBeenCalled();
  expect(await watch(4)).toMatchObject({ job: child.job, after: 4 });
});
