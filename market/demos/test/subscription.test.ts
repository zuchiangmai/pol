import { failure, start } from "@pol/app-kit/testing";
import type { DemosLiveStateWire, DemosThreadState } from "@pol/contract/svc/demos";
import type { ValueMap } from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import type { RemoteThreadSnapshot, RemoteThreadSubscribeSnapshot, WireMessageLike } from "../src/remote.ts";
import type { DemosCtx } from "../src/studio.ts";
import { projectHomeTurns } from "../src/turns.ts";
import { makeWireMessage } from "./test-entries.ts";

const owner = "did:zu:owner";
const city = "did:zu:city";

interface SubPush {
  readonly threadId?: string;
  readonly ownerDid?: string;
  readonly botId?: string;
  readonly state?: DemosThreadState;
  readonly cursor?: number;
  readonly messages?: readonly WireMessageLike[];
  readonly live?: DemosLiveStateWire;
  readonly tokens?: number;
  readonly origin?: { readonly kind: "chat" | "routine" | "event"; readonly triggerJson?: string; readonly verified: boolean };
  readonly omitThread?: boolean;
}

interface Stream {
  after: number;
  job: string;
  next: (push?: SubPush) => Promise<void>;
  end: (error?: Error) => void;
  closed: boolean;
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

function makeSubSnapshot(defaultJob: string, push: SubPush = {}): RemoteThreadSubscribeSnapshot {
  const threadId = push.threadId ?? defaultJob;
  const state = push.state ?? "running";
  const messages = push.messages ?? [];
  const cursor = push.cursor ?? Math.max(0, ...messages.map((m) => Number(m.eventSeq ?? m.seq)));
  return {
    threadId,
    state,
    cursor,
    messages,
    events: [],
    ...(push.live ? { live: push.live } : {}),
    ...(push.omitThread
      ? {}
      : {
          thread: {
            threadId,
            botId: push.botId ?? "demos",
            ownerDid: push.ownerDid ?? owner,
            title: "Read this",
            state,
            tokens: push.tokens ?? 10,
            artifactCount: 0,
            ...(push.origin ? { origin: push.origin } : {}),
            createdAt: 1,
            updatedAt: Math.max(1, cursor),
          },
        }),
  };
}

function makeGetSnapshot(
  opts: {
    readonly threadId?: string;
    readonly ownerDid?: string;
    readonly botId?: string;
    readonly state?: DemosThreadState;
    readonly cursor?: number;
    readonly messages?: readonly WireMessageLike[];
    readonly live?: DemosLiveStateWire;
    readonly tokens?: number;
    readonly origin?: { readonly kind: "chat" | "routine" | "event"; readonly triggerJson?: string; readonly verified: boolean };
    readonly deliverables?: RemoteThreadSnapshot["deliverables"];
  } = {},
): RemoteThreadSnapshot {
  const threadId = opts.threadId ?? "1";
  const state = opts.state ?? "running";
  const messages = opts.messages ?? [];
  const cursor = opts.cursor ?? Math.max(0, ...messages.map((m) => Number(m.eventSeq ?? m.seq)));
  return {
    thread: {
      threadId,
      botId: opts.botId ?? "demos",
      ownerDid: opts.ownerDid ?? owner,
      title: "Read this",
      state,
      tokens: opts.tokens ?? 10,
      artifactCount: opts.deliverables?.length ?? 0,
      ...(opts.origin ? { origin: opts.origin } : {}),
      createdAt: 1,
      updatedAt: Math.max(1, cursor),
    },
    messages,
    cursor,
    hasMoreBefore: false,
    queued: [],
    ...(opts.live ? { live: opts.live } : {}),
    ...(opts.deliverables ? { deliverables: opts.deliverables } : {}),
  };
}

async function setup() {
  const streams: Stream[] = [];
  const answer = vi.fn(async (): Promise<ValueMap> => ({ threadId: "1", state: "running" }));
  const sendFollowUp = vi.fn(async (threadId: string): Promise<ValueMap> => ({ threadId, state: "running" }));
  const list = vi.fn(async (): Promise<ValueMap> => ({ threads: [] }));
  const get = vi.fn(async (): Promise<RemoteThreadSnapshot> => {
    throw failure("deny");
  });
  let denySettings = false;
  const delays: number[] = [];
  let starts = 0;
  const app = {
    ...demos,
    apply(ctx: DemosCtx) {
      const agent = ctx["svc.demos"];
      if (!agent) throw new Error("Missing service");
      demos.apply({
        ...ctx,
        clock: {
          ...ctx.clock,
          pause: async (ms = 0) => {
            if (ms < 200) return;
            delays.push(ms);
            await new Promise(() => {});
          },
        },
        "svc.demos": {
          ...agent,
          watch(...args) {
            expect(args[0]).toBe("threads-subscribe");
            if (args[0] !== "threads-subscribe") throw new Error(`Unexpected watch call ${args[0]}`);
            const [, input, next, end] = args;
            const channel: Stream = {
              after: Number(input.afterEventSeq ?? input.afterSeq ?? 0),
              job: input.threadId,
              next: async (push = {}) => {
                (next as (view: RemoteThreadSubscribeSnapshot) => Promise<void> | void)(makeSubSnapshot(input.threadId, push));
                await flushMicrotasks();
              },
              end,
              closed: false,
            };
            streams.push(channel);
            return () => {
              channel.closed = true;
            };
          },
        },
      });
    },
  };
  const device = start(app, {
    me: owner,
    city,
    roles: ["coordinator"],
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") {
          if (denySettings) throw failure("deny");
          return { key: "ok", shortTexts: true };
        }
        if (call === "threads-create") {
          const id = String(++starts);
          return {
            thread: {
              threadId: id,
              botId: String(input.bot ?? "demos"),
              ownerDid: owner,
              title: "",
              state: "idle",
              tokens: 0,
              artifactCount: 0,
              createdAt: 1,
              updatedAt: 1,
            },
          };
        }
        if (call === "threads-send") {
          if (input.threadId) return sendFollowUp(String(input.threadId));
          return { threadId: String(++starts), state: "running" };
        }
        if (call === "threads-stop") return { threadId: String(input.threadId), state: "stopped" };
        if (call === "threads-answer") return answer();
        if (call === "threads-get") return (await get()) as unknown as ValueMap;
        if (call === "threads-list") return list();
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        return {};
      },
    },
  });
  onTestFinished(() => device.dispose());
  await device.settle();
  delays.length = 0;
  const model = device.model<DemosModel>("demos");
  const stream = async (index: number) => {
    await vi.waitFor(() => expect(streams[index]).toBeDefined());
    const result = streams[index];
    if (!result) throw new Error("Missing subscription");
    return result;
  };
  return {
    device,
    stream,
    model,
    streams,
    delays,
    list,
    get,
    answer,
    sendFollowUp,
    setDenySettings: (v: boolean) => {
      denySettings = v;
    },
    active: () => model.sources.state.getSnapshot().active,
  };
}

const userMsg = makeWireMessage({ threadId: "1", seq: 1, role: "user", at: 1, blocks: [{ kind: "text", text: "Read this" }] });
const replyMsg = makeWireMessage({ threadId: "1", seq: 2, role: "bot", at: 2, blocks: [{ kind: "text", text: "Ready" }] });

test("a short reply is visible only after commit and stays single across a dropped stream and duplicate frames", async () => {
  const { model, active, stream } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "demos" });
  const first = await stream(0);
  const toolCall = makeWireMessage({
    threadId: "1",
    seq: 2,
    role: "bot",
    at: 2,
    blocks: [{ kind: "tool", callId: "c", tool: "pol_message_user", status: "running" }],
  });
  const interim = makeWireMessage({
    threadId: "1",
    seq: 3,
    role: "bot",
    at: 3,
    blocks: [{ kind: "text", text: "Checking", interim: true }],
  });
  const done = makeWireMessage({
    threadId: "1",
    seq: 4,
    role: "bot",
    at: 4,
    blocks: [{ kind: "text", text: "Ready" }],
  });
  const visible = () => projectHomeTurns(active()).flatMap((turn) => (turn.kind === "assistant" ? [turn.text] : []));
  await first.next({ messages: [userMsg, toolCall], cursor: 2 });
  expect(active()?.text).toBeUndefined();
  expect(visible()).toEqual([]);

  first.end(failure("offline"));
  model.wake?.();
  const resumed = await stream(1);
  expect(resumed.after).toBe(2);
  await first.next({ messages: [interim], cursor: 3 });
  expect(visible()).toEqual([]);
  await resumed.next({ messages: [interim, interim], cursor: 3 });
  expect(visible()).toEqual(["Checking"]);
  await resumed.next({ messages: [done, interim], cursor: 4, state: "idle" });
  expect(visible()).toEqual(["Checking", "Ready"]);
  expect(active()?.text).toBe("Ready");
});

test("a dropped stream keeps the accepted view and resumes from its cursor before showing a decision", async () => {
  const { model, active, stream, streams, delays } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "demos" });
  const first = await stream(0);
  await first.next({ messages: [userMsg], cursor: 1, live: { phase: "streaming", text: "Reading" } });
  first.end(failure("offline"));
  await vi.waitFor(() => expect(delays).toHaveLength(1));
  expect(active()?.draftText).toBe("Reading");
  expect(active()?.pending).toBeUndefined();
  expect(first.closed).toBe(true);

  model.wake?.();
  const resumed = await stream(1);
  expect(resumed.after).toBe(1);
  await first.next({ state: "failed", cursor: 2, messages: [replyMsg] });
  expect(active()?.state).toBe("running");

  const questionPending = makeWireMessage({
    threadId: "1",
    seq: 3,
    eventSeq: 3,
    role: "bot",
    at: 3,
    blocks: [{ kind: "question", questionId: "review", prompt: "Proceed?", options: ["Yes", "No"], status: "pending" }],
  });
  await resumed.next({ state: "waiting_input", cursor: 3, messages: [questionPending, replyMsg, replyMsg, userMsg] });
  expect(active()?.question?.callId).toBe("review");
  expect(active()?.entries?.map((e) => e.entryId)).toEqual([1, 2, 3]);
  expect(active()?.draftText).toBeUndefined();
  expect(resumed.closed).toBe(false);

  const questionAnswered = makeWireMessage({
    threadId: "1",
    seq: 3,
    eventSeq: 4,
    role: "bot",
    at: 4,
    blocks: [{ kind: "question", questionId: "review", prompt: "Proceed?", options: ["Yes", "No"], status: "answered", answer: "Yes" }],
  });
  await resumed.next({ state: "running", cursor: 4, messages: [questionAnswered] });
  expect(active()?.pending).toBeUndefined();
  expect(active()?.entries?.map((e) => e.entryId)).toEqual([1, 2, 3]);

  const finalDone = makeWireMessage({ threadId: "1", seq: 4, eventSeq: 5, role: "bot", at: 5, blocks: [{ kind: "text", text: "Done" }] });
  await resumed.next({ state: "idle", cursor: 5, messages: [finalDone] });
  expect(active()?.state).toBe("done");
  expect(resumed.closed).toBe(true);
  expect(streams).toHaveLength(2);
});

test("a late approval receipt does not reopen an already completed stream", async () => {
  const { model, active, stream, streams, answer } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "demos" });
  const first = await stream(0);
  const review = makeWireMessage({
    threadId: "1",
    seq: 2,
    eventSeq: 2,
    role: "bot",
    at: 2,
    blocks: [{ kind: "question", questionId: "review", prompt: "Proceed?", options: ["Yes"], status: "pending" }],
  });
  await first.next({ state: "waiting_input", cursor: 2, messages: [userMsg, review] });
  answer.mockImplementationOnce(async () => {
    const decision = makeWireMessage({
      threadId: "1",
      seq: 2,
      eventSeq: 3,
      role: "bot",
      at: 3,
      blocks: [{ kind: "question", questionId: "review", prompt: "Proceed?", options: ["Yes"], status: "answered", answer: "Yes" }],
    });
    const done = makeWireMessage({ threadId: "1", seq: 3, eventSeq: 4, role: "bot", at: 4, blocks: [{ kind: "text", text: "Ready" }] });
    await first.next({ state: "idle", cursor: 4, messages: [decision, done] });
    return { threadId: "1", state: "running" };
  });
  const outcome = await model.commands.answer.run({ job: "1", callId: "review", choice: "Yes", allow: true });
  expect(answer).toHaveBeenCalledOnce();
  expect(outcome.ok).toBe(true);
  expect(active()?.state).toBe("done");
  expect(streams).toHaveLength(1);
});

test("only a newly sent turn reopens the stream when a send receipt arrives after completion", async () => {
  const { model, active, stream, streams, sendFollowUp } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "demos" });
  const first = await stream(0);
  await first.next({ messages: [userMsg], cursor: 1 });
  sendFollowUp.mockImplementationOnce(async (threadId) => {
    await first.next({
      state: "idle",
      cursor: 3,
      messages: [
        makeWireMessage({ threadId: "1", seq: 2, role: "user", at: 2, blocks: [{ kind: "text", text: "Read this" }] }),
        makeWireMessage({ threadId: "1", seq: 3, role: "bot", at: 3, blocks: [{ kind: "text", text: "Ready" }] }),
      ],
    });
    return { threadId, state: "running" };
  });
  expect((await model.commands.steer.run({ job: "1", text: "Read this" })).ok).toBe(true);
  expect(active()?.state).toBe("done");
  expect(streams).toHaveLength(1);
  sendFollowUp.mockResolvedValueOnce({ threadId: "1", state: "running" });
  expect((await model.commands.steer.run({ job: "1", text: "Another turn" })).ok).toBe(true);
  expect((await stream(1)).after).toBe(3);
});

test("replayed messages on a running stream cannot roll committed entries or live drafts back before final completion", async () => {
  const { model, stream, active } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "demos" });
  const first = await stream(0);
  await first.next({ messages: [userMsg, replyMsg], cursor: 2, live: { phase: "streaming", text: "New draft" } });
  const accepted = active();
  await first.next({ messages: [userMsg], cursor: 2, live: { phase: "streaming", text: "New draft" } });
  expect(active()).toBe(accepted);
  expect(first.closed).toBe(false);
  const doneMsg = makeWireMessage({ threadId: "1", seq: 3, role: "bot", at: 3, blocks: [{ kind: "text", text: "Ready" }] });
  await first.next({ state: "idle", cursor: 3, messages: [doneMsg] });
  expect(active()?.text).toBe("Ready");
  expect(first.closed).toBe(true);
});

test("deliverables hydrate on artifact completion and drop withdrawn content on subsequent refresh without retired checkpoints RPC", async () => {
  const { model, stream, active, device, get } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "demos" });
  const first = await stream(0);
  const artifactMsg = makeWireMessage({
    threadId: "1",
    seq: 2,
    role: "bot",
    at: 2,
    blocks: [
      {
        kind: "artifact",
        artifactId: "post",
        name: "Draft",
        version: 1,
        mime: "application/json",
        artifactKind: "post_article",
        description: "Draft",
        sizeBytes: 2,
      },
    ],
  });
  const deliverable = { id: "post", kind: "post_article" as const, title: "Draft", body: "{}", summary: "Draft", createdAt: 1 };
  get.mockResolvedValueOnce(
    makeGetSnapshot({
      state: "running",
      cursor: 2,
      messages: [userMsg, artifactMsg],
      deliverables: [deliverable],
    }),
  );
  await first.next({ messages: [userMsg, artifactMsg], cursor: 2 });
  await vi.waitFor(() => expect(active()?.deliverables).toHaveLength(1));
  expect(await model.commands.checkpoints.run({})).toMatchObject({ ok: true, data: { checkpoints: [] } });
  expect(device.calls.filter((c) => c.call === "checkpoints")).toHaveLength(0);

  get.mockResolvedValueOnce(
    makeGetSnapshot({
      state: "idle",
      cursor: 3,
      messages: [userMsg, makeWireMessage({ threadId: "1", seq: 3, role: "bot", at: 3, blocks: [{ kind: "text", text: "Final" }] })],
      deliverables: [],
    }),
  );
  await first.next({
    state: "idle",
    cursor: 3,
    messages: [makeWireMessage({ threadId: "1", seq: 3, role: "bot", at: 3, blocks: [{ kind: "text", text: "Final" }] })],
  });
  await model.commands.open.run({ job: "1" });
  expect(active()?.draftText).toBeUndefined();
  expect(active()?.deliverables).toEqual([]);
});

test("one job stream carries drafts, resumes from the accepted cursor and detaches on completion without reads during streaming", async () => {
  const { device, model, active, stream, streams, delays } = await setup();
  expect((await model.commands.dispatch.run({ ask: "Read this", bot: "demos" })).ok).toBe(true);
  const first = await stream(0);
  expect(first.after).toBe(0);
  await first.next({ messages: [userMsg], cursor: 1, live: { phase: "streaming", text: "Re" } });
  const entries = active()?.entries;
  await first.next({ messages: [], cursor: 1, live: { phase: "streaming", text: "Rea" } });
  expect(device.kept.get("demos/tasks\u00001")).toBeUndefined();
  expect(active()?.entries).toBe(entries);
  expect(model.sources.live?.getSnapshot().get("1")?.rawText).toBe("Rea");
  model.wake?.();
  expect(streams).toHaveLength(1);
  expect(delays).toHaveLength(0);
  expect(device.calls.filter((c) => c.call === "threads-get")).toHaveLength(0);
  first.end(failure("offline"));
  await vi.waitFor(() => expect(delays).toHaveLength(1));
  model.wake?.();
  const next = await stream(1);
  expect(first.closed).toBe(true);
  expect(next.after).toBe(1);
  await first.next({ state: "failed", cursor: 2 });
  expect(active()?.state).toBe("running");
  await next.next({ messages: [userMsg, replyMsg], cursor: 2, state: "idle" });
  next.end();
  await vi.waitFor(() => expect(next.closed).toBe(true));
  expect(active()?.entries?.map((e) => e.entryId)).toEqual([1, 2]);
  expect(active()?.text).toBe("Ready");
});

test.each(["wake", "refresh"] as const)("a single response from an older host stays idle until %s resumes its cursor", async (action) => {
  const { model, stream, streams, delays, active } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "demos" });
  const first = await stream(0);
  await first.next({ messages: [userMsg], cursor: 1 });
  first.end();
  expect(first.closed).toBe(true);
  expect(delays).toHaveLength(0);
  expect(streams).toHaveLength(1);
  if (action === "wake") model.wake?.();
  else await model.commands.configure.run({ refresh: true });
  const resumed = await stream(1);
  expect(resumed.after).toBe(1);
  await resumed.next({ state: "idle", cursor: 2, messages: [replyMsg] });
  expect(active()?.text).toBe("Ready");
  expect(resumed.closed).toBe(true);
});

test.each(["get", "watch"] as const)("a newer completion from %s wins when opening a running task", async (source) => {
  const { model, active, stream, get } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "demos" });
  const first = await stream(0);
  await first.next({ messages: [userMsg], cursor: 1, live: { phase: "streaming", text: "Re" } });
  get.mockImplementationOnce(async () => {
    if (source === "watch") {
      await first.next({ state: "idle", cursor: 2, messages: [replyMsg] });
      return makeGetSnapshot({ state: "running", cursor: 1, messages: [userMsg], live: { phase: "streaming", text: "Older" } });
    }
    await first.next({ cursor: 1, live: { phase: "streaming", text: "Rea" } });
    return makeGetSnapshot({ state: "idle", cursor: 2, messages: [userMsg, replyMsg] });
  });
  await model.commands.open.run({ job: "1" });
  await vi.waitFor(() => expect(active()?.state).toBe("done"));
  expect(active()?.text).toBe("Ready");
  expect(active()?.entries?.map((entry) => entry.entryId)).toEqual([1, 2]);
  expect(first.closed).toBe(true);
});

test("opening a waiting approval accepts a newer completion without restarting on duplicate or older snapshots", async () => {
  const { model, active, stream, streams, get } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "demos" });
  const first = await stream(0);
  const review = makeWireMessage({
    threadId: "1",
    seq: 2,
    eventSeq: 2,
    role: "bot",
    at: 2,
    blocks: [{ kind: "question", questionId: "scope", prompt: "Proceed?", options: ["Yes"], status: "pending" }],
  });
  await first.next({ state: "waiting_input", cursor: 2, messages: [userMsg, review] });
  const task = active();
  for (const snapshot of [
    makeGetSnapshot({ state: "waiting_input", cursor: 2, messages: [userMsg, review] }),
    makeGetSnapshot({ state: "idle", cursor: 1, messages: [userMsg] }),
  ]) {
    get.mockResolvedValueOnce(snapshot);
    await model.commands.open.run({ job: "1" });
    expect(active()).toBe(task);
    expect(first.closed).toBe(false);
  }
  const decision = makeWireMessage({
    threadId: "1",
    seq: 2,
    eventSeq: 3,
    role: "bot",
    at: 3,
    blocks: [{ kind: "question", questionId: "scope", prompt: "Proceed?", options: ["Yes"], status: "answered", answer: "Yes" }],
  });
  const done = makeWireMessage({ threadId: "1", seq: 3, eventSeq: 4, role: "bot", at: 4, blocks: [{ kind: "text", text: "Ready" }] });
  get.mockResolvedValueOnce(makeGetSnapshot({ state: "idle", cursor: 4, messages: [userMsg, decision, done] }));
  await model.commands.open.run({ job: "1" });
  expect(active()).toMatchObject({ state: "done", text: "Ready" });
  expect(active()?.pending).toBeUndefined();
  expect(active()?.entries?.map((entry) => entry.entryId)).toEqual([1, 2, 3]);
  expect(first.closed).toBe(true);
  expect(streams).toHaveLength(1);
});

test("a one-shot read cannot move a live stream past a missing event", async () => {
  const { model, stream, active, get, streams } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "demos" });
  const first = await stream(0);
  await first.next({ messages: [userMsg], cursor: 1, live: { phase: "streaming", text: "Reading" } });
  const gappedReply = makeWireMessage({ threadId: "1", seq: 3, role: "bot", at: 3, blocks: [{ kind: "text", text: "Incomplete" }] });
  get.mockResolvedValueOnce(makeGetSnapshot({ state: "idle", cursor: 3, messages: [userMsg, gappedReply] }));
  await model.commands.open.run({ job: "1" });
  expect(active()?.draftText).toBe("Reading");
  expect(active()?.entries).toHaveLength(1);
  expect(first.closed).toBe(false);
  await first.next({ messages: [replyMsg], cursor: 2, state: "idle" });
  expect(active()?.text).toBe("Ready");
  expect(streams).toHaveLength(1);
});

test("opening a live chat fetches just the missing entries and keeps its stream", async () => {
  const { device, model, active, stream, streams, get } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "demos" });
  const first = await stream(0);
  await first.next({ messages: [userMsg], cursor: 1 });
  const earlier = active()?.entries?.[0];
  get.mockResolvedValueOnce(makeGetSnapshot({ state: "running", cursor: 2, messages: [replyMsg] }));
  await model.commands.open.run({ job: "1" });
  expect(device.calls.findLast((call) => call.call === "threads-get")?.input.afterSeq).toBe(1);
  expect(active()?.entries?.[0]).toBe(earlier);
  expect(active()?.entries?.map((entry) => entry.entryId)).toEqual([1, 2]);
  expect(first.closed).toBe(false);
  const finalMsg = makeWireMessage({ threadId: "1", seq: 3, role: "bot", at: 3, blocks: [{ kind: "text", text: "Ready" }] });
  await first.next({ state: "idle", cursor: 3, messages: [replyMsg, finalMsg] });
  expect(active()?.entries?.map((entry) => entry.entryId)).toEqual([1, 2, 3]);
  expect(active()?.state).toBe("done");
  expect(streams).toHaveLength(1);
});

test("opening a routine still revalidates the complete record", async () => {
  const { device, model, stream, get } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "demos" });
  const first = await stream(0);
  const origin = { kind: "routine" as const, triggerJson: "{}", verified: false };
  await first.next({ messages: [userMsg], cursor: 1, origin });
  get.mockResolvedValueOnce(makeGetSnapshot({ state: "running", cursor: 1, messages: [userMsg], origin }));
  await model.commands.open.run({ job: "1" });
  expect(device.calls.findLast((call) => call.call === "threads-get")?.input.afterSeq).toBeUndefined();
  expect(first.closed).toBe(false);
});

test("a follow-up on a running stream stays on the live stream, and a follow-up after completion opens at the latest cursor", async () => {
  const { model, active, stream, streams, sendFollowUp } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "demos" });
  const first = await stream(0);
  await first.next({ messages: [userMsg], cursor: 1 });
  sendFollowUp.mockResolvedValueOnce({ threadId: "1", state: "running" });
  expect((await model.commands.steer.run({ job: "1", text: "Follow up" })).ok).toBe(true);
  expect(first.closed).toBe(false);
  expect(streams).toHaveLength(1);

  await first.next({
    messages: [makeWireMessage({ threadId: "1", seq: 2, role: "user", at: 2, blocks: [{ kind: "text", text: "Follow up" }] })],
    cursor: 2,
  });
  await first.next({
    state: "idle",
    cursor: 3,
    messages: [makeWireMessage({ threadId: "1", seq: 3, role: "bot", at: 3, blocks: [{ kind: "text", text: "Ready" }] })],
  });
  expect(active()?.entries?.map((entry) => entry.entryId)).toEqual([1, 2, 3]);
  expect(first.closed).toBe(true);
  expect(streams).toHaveLength(1);

  sendFollowUp.mockResolvedValueOnce({ threadId: "1", state: "running" });
  expect((await model.commands.steer.run({ job: "1", text: "Second turn" })).ok).toBe(true);
  const next = await stream(1);
  expect(next.after).toBe(3);
  await next.next({
    messages: [makeWireMessage({ threadId: "1", seq: 4, role: "user", at: 4, blocks: [{ kind: "text", text: "Second turn" }] })],
    cursor: 4,
  });
  await next.next({
    state: "idle",
    cursor: 5,
    messages: [makeWireMessage({ threadId: "1", seq: 5, role: "bot", at: 5, blocks: [{ kind: "text", text: "New reply" }] })],
  });
  expect(active()?.entries?.map((entry) => entry.entryId)).toEqual([1, 2, 3, 4, 5]);
  expect(active()?.text).toBe("New reply");
  expect(streams).toHaveLength(2);
});

test("a delayed history response cannot restart a job completed by its stream", async () => {
  const { device, model, list, stream, streams, active } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "demos" });
  const first = await stream(0);
  await first.next({ messages: [userMsg], cursor: 1 });
  list.mockImplementationOnce(async () => {
    await first.next({ messages: [replyMsg], cursor: 2, state: "idle" });
    return {
      threads: [
        {
          threadId: "1",
          ownerDid: owner,
          botId: "demos",
          title: "Read this",
          state: "running",
          tokens: 10,
          artifactCount: 0,
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    };
  });
  model.wake?.();
  await device.settle();
  expect(active()?.state).toBe("done");
  expect(active()?.text).toBe("Ready");
  expect(streams).toHaveLength(1);
});

test("stopping a private job rejects late drafts and accepts the confirmed stop at its cursor", async () => {
  const { model, stream, active } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "demos" });
  const first = await stream(0);
  await first.next({ messages: [userMsg], cursor: 1, live: { phase: "streaming", text: "Re" } });
  expect((await model.commands.stop.run({ job: "1" })).ok).toBe(true);
  const final = await stream(1);
  expect(first.closed).toBe(true);
  expect(final.after).toBe(1);
  await first.next({ cursor: 1, live: { phase: "streaming", text: "Late" } });
  await final.next({ cursor: 1, live: { phase: "streaming", text: "Earlier" } });
  expect(active()?.state).toBe("stopped");
  expect(active()?.draftText).toBeUndefined();
  await final.next({
    state: "stopped",
    cursor: 2,
    messages: [makeWireMessage({ threadId: "1", seq: 2, role: "system", at: 2, blocks: [{ kind: "text", text: "stopped by user" }] })],
  });
  expect(active()?.entries?.at(-1)).toMatchObject({ kind: "status", text: "stopped by user" });
  expect(active()?.stopReason).toBe("stopped by user");
  expect(final.closed).toBe(true);
});

test("a stream with the wrong owner is refused without saving a private reply", async () => {
  const { model, stream, active, delays, streams } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "demos" });
  const first = await stream(0);
  await first.next({
    ownerDid: "did:zu:other",
    state: "idle",
    cursor: 2,
    messages: [makeWireMessage({ threadId: "1", seq: 2, role: "bot", at: 2, blocks: [{ kind: "text", text: "Private" }] })],
  });
  expect(first.closed).toBe(true);
  expect(streams).toHaveLength(1);
  expect(delays).toHaveLength(0);
  expect(active()?.text).toBeUndefined();
  expect(model.sources.state.getSnapshot().error).toBeTruthy();
});

test.each(["account change", "role revocation"] as const)(
  "%s discards in-flight snapshots and cancels the subscription",
  async (change) => {
    const { device, model, stream, active, setDenySettings } = await setup();
    await model.commands.dispatch.run({ ask: "Read this", bot: "demos" });
    const stale = await stream(0);
    if (change === "account change") {
      device.as("did:zu:other", ["coordinator"]);
    } else {
      setDenySettings(true);
      device.as(owner, []);
    }
    await device.settle();
    expect(stale.closed).toBe(true);
    await stale.next({
      state: "idle",
      cursor: 2,
      messages: [makeWireMessage({ threadId: "1", seq: 2, role: "bot", at: 2, blocks: [{ kind: "text", text: "Private" }] })],
    });
    expect(active()).toBeUndefined();
  },
);

test("identical messages share one live stream and reconnect from the last confirmation", async () => {
  const { device, model, active, stream, streams } = await setup();
  const inMemoryEntries = () => model.sources.state.getSnapshot().libraryTasks.find((t) => t.job === "1")?.entries;
  await model.commands.dispatch.run({ ask: "Read this", bot: "demos" });
  const first = await stream(0);
  expect(active()?.entries ?? []).toEqual([]);
  expect(inMemoryEntries() ?? []).toEqual([]);
  expect(device.kept.get("demos/tasks\u00001")).toBeUndefined();
  await first.next({ messages: [userMsg], cursor: 1 });
  for (const seq of [2, 3]) {
    const previous = active()?.entries;
    expect((await model.commands.steer.run({ job: "1", text: "Read this" })).ok).toBe(true);
    expect(streams).toHaveLength(1);
    expect(first.closed).toBe(false);
    expect(active()?.entries).toEqual(previous);
    expect(inMemoryEntries()).toEqual(previous);
    const followUp = makeWireMessage({ threadId: "1", seq, role: "user", at: seq, blocks: [{ kind: "text", text: "Read this" }] });
    await first.next({ messages: [followUp, followUp], cursor: seq });
    expect(active()?.entries).toHaveLength(seq);
  }
  expect(active()?.entries?.map((e) => e.entryId)).toEqual([1, 2, 3]);
  expect(inMemoryEntries()).toEqual(active()?.entries);
  expect(device.calls.filter((c) => c.call === "threads-get")).toHaveLength(0);
  first.end(failure("offline"));
  model.wake?.();
  const resumed = await stream(1);
  expect(resumed.after).toBe(3);
  await resumed.next({
    state: "idle",
    cursor: 4,
    messages: [makeWireMessage({ threadId: "1", seq: 4, role: "bot", at: 4, blocks: [{ kind: "text", text: "Ready" }] })],
  });
  expect(active()?.entries?.map((e) => e.entryId)).toEqual([1, 2, 3, 4]);
});

test("a completed conversation receives a late delegated answer off screen and retries a failed read without switching chats", async () => {
  const { model, stream, list, get, device, active } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "demos" });
  const first = await stream(0);
  await first.next({ state: "idle", cursor: 2, messages: [userMsg, replyMsg] });
  expect(first.closed).toBe(true);
  await device.settle();
  await model.commands.dispatch.run({ ask: "Another question", bot: "demos", continueBot: false });
  await stream(1);
  expect(active()?.job).toBe("2");

  get.mockReset();
  const callsBefore = device.calls.length;
  const answerMsg = makeWireMessage({ threadId: "1", seq: 3, role: "bot", at: 3, blocks: [{ kind: "text", text: "Review complete" }] });
  const threadRow = {
    threadId: "1",
    ownerDid: owner,
    botId: "demos",
    title: "Read this",
    state: "idle" as const,
    tokens: 20,
    artifactCount: 0,
    createdAt: 1,
    updatedAt: 3,
  };
  list.mockResolvedValue({ threads: [threadRow, { ...threadRow, threadId: "private", ownerDid: "did:zu:someone" }] });
  get.mockRejectedValueOnce(failure("offline")).mockResolvedValue(
    makeGetSnapshot({
      threadId: "1",
      state: "idle",
      tokens: 20,
      cursor: 3,
      messages: [userMsg, replyMsg, answerMsg],
    }),
  );
  const saved = () => model.sources.state.getSnapshot().libraryTasks.find((t) => t.job === "1");
  model.wake?.();
  await device.settle();
  expect(get).toHaveBeenCalledOnce();
  expect(saved()?.text).toBe("Ready");
  model.wake?.();
  await device.settle();
  await vi.waitFor(() => expect(saved()?.text).toBe("Review complete"));
  model.wake?.();
  await device.settle();
  expect(get).toHaveBeenCalledTimes(2);
  expect(saved()?.entries).toHaveLength(3);
  expect(active()?.job).toBe("2");
  expect(
    device.calls
      .slice(callsBefore)
      .filter((c) => c.call === "threads-get")
      .map((c) => c.input.threadId),
  ).toEqual(["1", "1"]);
});

test("threadless subscribe frames stamp updatedAt from injected clock instead of ambient Date.now", async () => {
  const { model, active, stream, device } = await setup();
  const injectedNow = device.ctx.clock.now();
  await model.commands.dispatch.run({ ask: "Read this", bot: "demos" });
  const first = await stream(0);
  await first.next({ messages: [userMsg], cursor: 1 });
  await first.next({ omitThread: true, state: "idle", cursor: 2, messages: [replyMsg] });
  expect(active()?.state).toBe("done");
  expect(active()?.text).toBe("Ready");
  expect(active()?.updatedAt).toBe(injectedNow);
});
