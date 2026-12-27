import { failure, start } from "@pol/app-kit/testing";
import type { DemosLiveStateWire, DemosThreadState } from "@pol/contract/svc/demos";
import type { ValueMap } from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import { projectChat } from "../src/chat.ts";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import type { RemoteThreadSubscribeSnapshot, WireMessageLike } from "../src/remote.ts";
import type { DemosCtx } from "../src/studio.ts";
import { LIVE_THROTTLE_MS } from "../src/turn-store.ts";
import { makeWireMessage } from "./test-entries.ts";

const city = "did:zu:city";
const owner = "did:zu:owner";

interface SubscribePush {
  readonly state: DemosThreadState;
  readonly cursor: number;
  readonly messages?: readonly WireMessageLike[];
  readonly live?: DemosLiveStateWire;
  readonly tokens?: number;
}

interface WatchStream {
  readonly afterSeq: number;
  readonly afterEventSeq: number;
  readonly threadId: string;
  readonly next: (snap: SubscribePush) => Promise<void> | void;
  readonly end: (error?: Error) => void;
  closed: boolean;
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (reason?: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

function toSubSnap(threadId: string, push: SubscribePush): RemoteThreadSubscribeSnapshot {
  return {
    threadId,
    state: push.state,
    cursor: push.cursor,
    messages: push.messages ?? [],
    events: [],
    ...(push.live ? { live: push.live } : {}),
    thread: {
      threadId,
      botId: "demos",
      ownerDid: owner,
      title: "Chat",
      state: push.state,
      tokens: push.tokens ?? 8,
      artifactCount: 0,
      createdAt: 1,
      updatedAt: Math.max(1, push.cursor),
    },
  };
}

test("dispatch and steer surface optimistic PendingSend in 0 ms without busy freeze, retain across job binding until committed user event lands, clear on outcome_unknown, and roll back on error", async () => {
  const streams: WatchStream[] = [];
  const capturedRequestIds: string[] = [];
  let startHandler: (input: Record<string, unknown>) => Promise<ValueMap> = async () => ({
    threadId: "chat-1",
    state: "running",
  });
  let sayHandler: (input: Record<string, unknown>) => Promise<ValueMap> = async (input) => ({
    threadId: String(input.threadId),
    state: "running",
  });
  let latestThreadState: DemosThreadState = "running";
  let latestCursor = 0;
  let latestMessages: WireMessageLike[] = [];
  const apps = [
    {
      app: "events",
      title: "Events",
      summary: "Events",
      commands: { list: { doc: "List events.", effect: "read" as const, args: { type: "map" as const, fields: {} } } },
    },
  ];

  const app = {
    ...demos,
    apply(ctx: DemosCtx) {
      const agent = ctx["svc.demos"];
      if (!agent) throw new Error("Missing demos service");
      demos.apply({
        ...ctx,
        "svc.demos": {
          ...agent,
          watch(...args) {
            expect(args[0]).toBe("threads-subscribe");
            if (args[0] !== "threads-subscribe") throw new Error(`Unexpected watch call ${args[0]}`);
            const [, input, next, end] = args;
            const channel: WatchStream = {
              afterSeq: Number(input.afterSeq ?? 0),
              afterEventSeq: Number(input.afterEventSeq ?? 0),
              threadId: input.threadId,
              next: async (snap) => {
                latestThreadState = snap.state;
                latestCursor = Math.max(latestCursor, snap.cursor);
                if (snap.messages?.length) {
                  const bySeq = new Map(latestMessages.map((m) => [Number(m.seq), m]));
                  for (const m of snap.messages) bySeq.set(Number(m.seq), m);
                  latestMessages = [...bySeq.values()].sort((a, b) => Number(a.seq) - Number(b.seq));
                }
                await (next as (view: RemoteThreadSubscribeSnapshot) => Promise<void> | void)(toSubSnap(input.threadId, snap));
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
    commandBus: {
      async listApps() {
        return apps;
      },
      async describeApp(name) {
        return apps.find((item) => item.app === name);
      },
      async invoke() {
        return { ok: true as const, data: {} };
      },
    },
    services: {
      async demos(call, input): Promise<ValueMap> {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-create") {
          return {
            thread: {
              threadId: "chat-new",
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
          capturedRequestIds.push(String(input.requestId ?? ""));
          if (input.threadId === "chat-1") return sayHandler(input);
          return startHandler(input);
        }
        if (call === "threads-get") {
          const afterSeq = Number(input.afterSeq ?? 0);
          return {
            thread: {
              threadId: String(input.threadId),
              botId: "demos",
              ownerDid: owner,
              title: "First prompt",
              state: latestThreadState,
              tokens: 20,
              artifactCount: 0,
              createdAt: 1,
              updatedAt: Math.max(1, latestCursor),
            },
            messages: latestMessages.filter((m) => Number(m.seq) > afterSeq),
            cursor: latestCursor,
            hasMoreBefore: false,
            queued: [],
          } as unknown as ValueMap;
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
  expect((await model.commands.plugins.run({})).ok).toBe(true);
  expect((await model.commands.saveBot.run({ id: "demos", name: "Demos", plugins: ["events"] })).ok).toBe(true);
  await device.settle();

  let sawBusy = false;
  const unsub = model.sources.state.subscribe(() => {
    if (model.sources.state.getSnapshot().busy) sawBusy = true;
  });
  onTestFinished(unsub);

  let firstStartResolved = false;
  const firstStart = deferred<ValueMap>();
  startHandler = async () => {
    const val = await firstStart.promise;
    firstStartResolved = true;
    return val;
  };

  const firstDispatch = model.commands.dispatch.run({ ask: "First prompt", bot: "demos" });
  await vi.waitFor(() =>
    expect(model.sources.state.getSnapshot().pendingSubmissions).toMatchObject([
      { bot: "demos", text: "First prompt", delivery: "sending" },
    ]),
  );
  expect(firstStartResolved).toBe(false);
  expect(model.sources.state.getSnapshot().busy).toBe(false);

  firstStart.resolve({ threadId: "chat-1", state: "running" });
  expect((await firstDispatch).ok).toBe(true);
  const firstReqId = capturedRequestIds.at(-1) ?? "";
  await vi.waitFor(() => expect(streams.length).toBe(1));
  await streams[0]?.next({
    state: "idle",
    cursor: 2,
    tokens: 8,
    messages: [
      makeWireMessage({
        threadId: "chat-1",
        seq: 1,
        role: "user",
        at: 1,
        requestId: firstReqId,
        blocks: [{ kind: "text", text: "First prompt" }],
      }),
      makeWireMessage({
        threadId: "chat-1",
        seq: 2,
        role: "bot",
        at: 2,
        blocks: [{ kind: "text", text: "First answer" }],
      }),
    ],
  });
  await vi.waitFor(() => expect(model.sources.state.getSnapshot().pendingSubmissions).toBeUndefined());

  const continuedStart = deferred<ValueMap>();
  startHandler = () => continuedStart.promise;

  const secondDispatch = model.commands.dispatch.run({ ask: "Continued prompt", bot: "demos" });
  await vi.waitFor(() =>
    expect(model.sources.state.getSnapshot().pendingSubmissions).toMatchObject([
      { bot: "demos", text: "Continued prompt", delivery: "sending" },
    ]),
  );
  const snapBeforeSecondResolve = model.sources.state.getSnapshot();
  expect(snapBeforeSecondResolve.busy).toBe(false);
  expect(snapBeforeSecondResolve.pendingSubmissions?.[0]?.job).toBeUndefined();

  continuedStart.resolve({ threadId: "chat-1", state: "running" });
  expect((await secondDispatch).ok).toBe(true);
  const secondReqId = capturedRequestIds.at(-1) ?? "";

  const snapAfterJobBound = model.sources.state.getSnapshot();
  expect(snapAfterJobBound.busy).toBe(false);
  expect(snapAfterJobBound.pendingSubmissions).toMatchObject([
    { bot: "demos", job: "chat-1", afterSeq: 2, text: "Continued prompt", delivery: "accepted" },
  ]);

  await vi.waitFor(() => expect(streams.length).toBe(2));
  await streams[1]?.next({
    state: "running",
    cursor: 3,
    tokens: 16,
    messages: [
      makeWireMessage({
        threadId: "chat-1",
        seq: 3,
        role: "user",
        at: 3,
        requestId: secondReqId,
        blocks: [{ kind: "text", text: "Continued prompt" }],
      }),
    ],
  });

  await vi.waitFor(() => expect(model.sources.state.getSnapshot().pendingSubmissions).toBeUndefined());
  const snapAfterCommittedUser = model.sources.state.getSnapshot();
  const projected = projectChat(snapAfterCommittedUser.active, snapAfterCommittedUser.libraryTasks, { owner, bot: "demos" });
  expect(projected.rows.some((row) => row.turn.kind === "user" && row.turn.text === "Continued prompt")).toBe(true);

  await streams[1]?.next({
    state: "idle",
    cursor: 4,
    tokens: 20,
    messages: [
      makeWireMessage({
        threadId: "chat-1",
        seq: 4,
        role: "bot",
        at: 4,
        blocks: [{ kind: "text", text: "Second answer" }],
      }),
    ],
  });

  const steerGate = deferred<ValueMap>();
  sayHandler = () => steerGate.promise;
  const steerCall = model.commands.steer.run({ job: "chat-1", text: "Follow-up question" });
  await vi.waitFor(() =>
    expect(model.sources.state.getSnapshot().pendingSubmissions).toMatchObject([
      { bot: "demos", job: "chat-1", afterSeq: 4, text: "Follow-up question" },
    ]),
  );
  steerGate.resolve({ threadId: "chat-1", state: "running" });
  expect((await steerCall).ok).toBe(true);
  const steerReqId = capturedRequestIds.at(-1) ?? "";
  expect(model.sources.state.getSnapshot().pendingSubmissions).toMatchObject([
    { bot: "demos", job: "chat-1", afterSeq: 4, text: "Follow-up question" },
  ]);
  await vi.waitFor(() => expect(streams.length).toBe(3));
  await streams[2]?.next({
    state: "idle",
    cursor: 6,
    tokens: 25,
    messages: [
      makeWireMessage({
        threadId: "chat-1",
        seq: 5,
        role: "user",
        at: 5,
        requestId: steerReqId,
        blocks: [{ kind: "text", text: "Follow-up question" }],
      }),
      makeWireMessage({
        threadId: "chat-1",
        seq: 6,
        role: "bot",
        at: 6,
        blocks: [{ kind: "text", text: "Third answer" }],
      }),
    ],
  });
  await vi.waitFor(() => expect(model.sources.state.getSnapshot().pendingSubmissions).toBeUndefined());

  const refusedStart = deferred<ValueMap>();
  startHandler = () => refusedStart.promise;
  const failedDispatch = model.commands.dispatch.run({ ask: "Will fail start", bot: "demos", continueBot: false });
  await vi.waitFor(() =>
    expect(model.sources.state.getSnapshot().pendingSubmissions).toMatchObject([{ bot: "demos", text: "Will fail start" }]),
  );
  refusedStart.reject(failure("invalid", "demos/threads-send answered 400: Invalid request", "demos", "threads-send"));
  expect((await failedDispatch).ok).toBe(false);
  expect(model.sources.state.getSnapshot().pendingSubmissions).toBeUndefined();

  const refusedSay = deferred<ValueMap>();
  sayHandler = () => refusedSay.promise;
  const failedSteer = model.commands.steer.run({ job: "chat-1", text: "Will fail say" });
  await vi.waitFor(() =>
    expect(model.sources.state.getSnapshot().pendingSubmissions).toMatchObject([{ bot: "demos", job: "chat-1", text: "Will fail say" }]),
  );
  refusedSay.reject(failure("invalid", "demos/threads-send answered 400: Invalid request", "demos", "threads-send"));
  expect((await failedSteer).ok).toBe(false);
  expect(model.sources.state.getSnapshot().pendingSubmissions).toBeUndefined();

  const lostReceiptSay = deferred<ValueMap>();
  sayHandler = () => lostReceiptSay.promise;
  const uncertainSteer = model.commands.steer.run({ job: "chat-1", text: "Lost receipt turn" });
  await vi.waitFor(() =>
    expect(model.sources.state.getSnapshot().pendingSubmissions).toMatchObject([
      { bot: "demos", job: "chat-1", text: "Lost receipt turn" },
    ]),
  );
  lostReceiptSay.reject(failure("timeout", "demos/threads-send: lost HTTP response", "demos", "threads-send"));
  const uncertainOut = await uncertainSteer;
  expect(uncertainOut.ok).toBe(false);
  if (!uncertainOut.ok) expect(uncertainOut.error.code).toBe("outcome_unknown");
  expect(model.sources.state.getSnapshot().pendingSubmissions).toMatchObject([
    { operation: "demos.send", delivery: "unknown", text: "Lost receipt turn" },
  ]);

  apps.length = 0;
  expect((await model.commands.steer.run({ job: "chat-1", text: "Use revoked app", selectedApps: ["events"] })).ok).toBe(false);
  expect(sawBusy).toBe(false);
});

test("saveMemory and saveRoutine update state optimistically before RPC completion and roll back on RPC failure", async () => {
  let memoryHandler: (input: Record<string, unknown>) => Promise<ValueMap> = async () => ({});
  let routineHandler: (input: Record<string, unknown>) => Promise<ValueMap> = async () => ({});

  const device = start(demos, {
    me: owner,
    city,
    roles: ["coordinator"],
    services: {
      async demos(call, input): Promise<ValueMap> {
        if (call === "settings-get") return { key: "ok" };
        if (call === "memory-save") return memoryHandler(input);
        if (call === "routines-save") return routineHandler(input);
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
  const snap = () => model.sources.state.getSnapshot();

  const memSave1 = deferred<ValueMap>();
  memoryHandler = () => memSave1.promise;
  const memCreatePromise = model.commands.saveMemory.run({ bot: "demos", topic: "Style", text: "Lead with numbers" });
  await vi.waitFor(() => expect(snap().memories.map((m) => m.text)).toEqual(["Lead with numbers"]));
  expect(snap().busy).toBe(false);

  memSave1.resolve({
    memory: { id: "mem_srv_1", bot: "demos", topic: "Style", origin: "owner", text: "Lead with numbers", updatedAt: 10 },
  });
  expect((await memCreatePromise).ok).toBe(true);
  expect(snap().memories).toMatchObject([{ id: "mem_srv_1", text: "Lead with numbers" }]);

  const memEditFail = deferred<ValueMap>();
  memoryHandler = () => memEditFail.promise;
  const memEditPromise = model.commands.saveMemory.run({ bot: "demos", id: "mem_srv_1", topic: "Style", text: "Unsaved edit" });
  await vi.waitFor(() => expect(snap().memories.map((m) => m.text)).toEqual(["Unsaved edit"]));
  memEditFail.reject(new Error("Write rejected"));
  expect((await memEditPromise).ok).toBe(false);
  expect(snap().memories).toMatchObject([{ id: "mem_srv_1", text: "Lead with numbers" }]);

  const memNewFail = deferred<ValueMap>();
  memoryHandler = () => memNewFail.promise;
  const memNewFailPromise = model.commands.saveMemory.run({ bot: "demos", topic: "Extra", text: "Transient note" });
  await vi.waitFor(() =>
    expect(
      snap()
        .memories.map((m) => m.text)
        .sort(),
    ).toEqual(["Lead with numbers", "Transient note"]),
  );
  memNewFail.reject(new Error("Write rejected"));
  expect((await memNewFailPromise).ok).toBe(false);
  expect(snap().memories).toMatchObject([{ id: "mem_srv_1", text: "Lead with numbers" }]);

  const rtSave1 = deferred<ValueMap>();
  routineHandler = () => rtSave1.promise;
  const rtCreatePromise = model.commands.saveRoutine.run({
    bot: "demos",
    name: "Morning digest",
    prompt: "Summarize active proposals",
    schedule: "0 9 * * *",
  });
  await flushMicrotasks();
  expect(snap().routines).toMatchObject([{ name: "Morning digest", schedule: "0 9 * * *" }]);
  expect(snap().busy).toBe(false);

  rtSave1.resolve({
    routine: {
      id: "rt_srv_1",
      botId: "demos",
      ownerDid: owner,
      name: "Morning digest",
      prompt: "Summarize active proposals",
      enabled: true,
      schedule: "0 9 * * *",
      createdAt: 10,
      updatedAt: 10,
    },
  });
  expect((await rtCreatePromise).ok).toBe(true);
  expect(snap().routines).toMatchObject([{ id: "rt_srv_1", name: "Morning digest" }]);

  const rtEditFail = deferred<ValueMap>();
  routineHandler = () => rtEditFail.promise;
  const rtEditPromise = model.commands.saveRoutine.run({
    bot: "demos",
    id: "rt_srv_1",
    name: "Broken schedule",
    prompt: "Summarize active proposals",
    schedule: "0 11 * * *",
  });
  await flushMicrotasks();
  expect(snap().routines).toMatchObject([{ id: "rt_srv_1", name: "Broken schedule", schedule: "0 11 * * *" }]);
  rtEditFail.reject(new Error("Routine save failed"));
  expect((await rtEditPromise).ok).toBe(false);
  expect(snap().routines).toMatchObject([{ id: "rt_srv_1", name: "Morning digest", schedule: "0 9 * * *" }]);

  const rtNewFail = deferred<ValueMap>();
  routineHandler = () => rtNewFail.promise;
  const rtNewFailPromise = model.commands.saveRoutine.run({
    bot: "demos",
    name: "Transient routine",
    prompt: "Check inbox",
    schedule: "0 12 * * *",
  });
  await flushMicrotasks();
  expect(
    snap()
      .routines.map((r) => r.name)
      .sort(),
  ).toEqual(["Morning digest", "Transient routine"]);
  rtNewFail.reject(new Error("Routine save failed"));
  expect((await rtNewFailPromise).ok).toBe(false);
  expect(snap().routines).toMatchObject([{ id: "rt_srv_1", name: "Morning digest" }]);
});

test("draftText-only streaming flushes token 1 immediately, coalesces burst deltas, and flushes immediately on committed events or completion", async () => {
  const streams: WatchStream[] = [];
  const batchWindows: Array<() => void> = [];
  let currentState: DemosThreadState = "running";
  let currentCursor = 0;
  let currentMessages: WireMessageLike[] = [];

  const app = {
    ...demos,
    apply(ctx: DemosCtx) {
      const agent = ctx["svc.demos"];
      if (!agent) throw new Error("Missing demos service");
      demos.apply({
        ...ctx,
        clock: {
          ...ctx.clock,
          pause: (ms = 0) => {
            if (ms === LIVE_THROTTLE_MS) {
              return new Promise<void>((resolve) => {
                batchWindows.push(resolve);
              });
            }
            return ctx.clock.pause ? ctx.clock.pause(ms) : Promise.resolve();
          },
        },
        "svc.demos": {
          ...agent,
          watch(...args) {
            expect(args[0]).toBe("threads-subscribe");
            if (args[0] !== "threads-subscribe") throw new Error(`Unexpected watch call ${args[0]}`);
            const [, input, next, end] = args;
            const channel: WatchStream = {
              afterSeq: Number(input.afterSeq ?? 0),
              afterEventSeq: Number(input.afterEventSeq ?? 0),
              threadId: input.threadId,
              next: async (snap) => {
                currentState = snap.state;
                currentCursor = Math.max(currentCursor, snap.cursor);
                if (snap.messages?.length) {
                  const bySeq = new Map(currentMessages.map((m) => [Number(m.seq), m]));
                  for (const m of snap.messages) bySeq.set(Number(m.seq), m);
                  currentMessages = [...bySeq.values()].sort((a, b) => Number(a.seq) - Number(b.seq));
                }
                await (next as (view: RemoteThreadSubscribeSnapshot) => Promise<void> | void)(toSubSnap(input.threadId, snap));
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
      async demos(call, input): Promise<ValueMap> {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-send") return { threadId: "stream-1", state: "running" };
        if (call === "threads-get") {
          const afterSeq = Number(input.afterSeq ?? 0);
          return {
            thread: {
              threadId: "stream-1",
              botId: "demos",
              ownerDid: owner,
              title: "Stream test",
              state: currentState,
              tokens: 5,
              artifactCount: 0,
              createdAt: 1,
              updatedAt: Math.max(1, currentCursor),
            },
            messages: currentMessages.filter((m) => Number(m.seq) > afterSeq),
            cursor: currentCursor,
            hasMoreBefore: false,
            queued: [],
          } as unknown as ValueMap;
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
  expect((await model.commands.dispatch.run({ ask: "Stream test", bot: "demos" })).ok).toBe(true);
  await vi.waitFor(() => expect(streams.length).toBe(1));
  const channel = streams[0];
  if (!channel) throw new Error("Missing watch channel");

  await channel.next({
    state: "running",
    cursor: 1,
    messages: [makeWireMessage({ threadId: "stream-1", seq: 1, role: "user", at: 1, blocks: [{ kind: "text", text: "Stream test" }] })],
  });

  let activeTransitions = 0;
  let lastActive = model.sources.state.getSnapshot().active;
  const unsub = model.sources.state.subscribe(() => {
    const nextActive = model.sources.state.getSnapshot().active;
    if (nextActive !== lastActive) {
      lastActive = nextActive;
      activeTransitions += 1;
    }
  });
  onTestFinished(unsub);

  const liveSource = model.sources.live;
  if (!liveSource) throw new Error("Missing live source");
  let liveTransitions = 0;
  const unsubLive = liveSource.subscribe(() => {
    liveTransitions += 1;
  });
  onTestFinished(unsubLive);

  await channel.next({ state: "running", cursor: 1, live: { phase: "streaming", text: "Token 1" } });
  expect(liveSource.getSnapshot().get("stream-1")?.rawText).toBe("Token 1");
  expect(liveTransitions).toBe(1);
  expect(activeTransitions).toBe(0);
  expect(batchWindows.length).toBe(1);

  await channel.next({ state: "running", cursor: 1, live: { phase: "streaming", text: "Token 1 Token 2" } });
  await channel.next({ state: "running", cursor: 1, live: { phase: "streaming", text: "Token 1 Token 2 Token 3" } });
  await channel.next({ state: "running", cursor: 1, live: { phase: "streaming", text: "Token 1 Token 2 Token 3 Token 4" } });
  expect(liveTransitions).toBe(1);
  expect(activeTransitions).toBe(0);
  expect(liveSource.getSnapshot().get("stream-1")?.rawText).toBe("Token 1");

  batchWindows.shift()?.();
  await vi.waitFor(() => expect(liveSource.getSnapshot().get("stream-1")?.rawText).toBe("Token 1 Token 2 Token 3 Token 4"));
  expect(liveTransitions).toBe(2);
  expect(activeTransitions).toBe(0);
  expect(batchWindows.length).toBe(1);

  await channel.next({ state: "running", cursor: 1, live: { phase: "streaming", text: "Token 1 Token 2 Token 3 Token 4 Token 5" } });
  expect(liveTransitions).toBe(2);

  await channel.next({
    state: "running",
    cursor: 2,
    live: { phase: "streaming", text: "Token 1 Token 2 Token 3 Token 4 Token 5" },
    messages: [
      makeWireMessage({
        threadId: "stream-1",
        seq: 2,
        role: "bot",
        at: 2,
        blocks: [{ kind: "tool", callId: "c1", tool: "web_search", status: "done" }],
      }),
    ],
  });
  expect(activeTransitions).toBe(1);
  expect(model.sources.state.getSnapshot().active?.entries?.map((e) => e.entryId)).toEqual([1, 2]);
  expect(liveSource.getSnapshot().get("stream-1")?.rawText).toBe("Token 1 Token 2 Token 3 Token 4 Token 5");

  batchWindows.shift()?.();
  await flushMicrotasks();
  expect(activeTransitions).toBe(1);

  await channel.next({ state: "running", cursor: 2, live: { phase: "streaming", text: "Post-tool token 1" } });
  expect(liveSource.getSnapshot().get("stream-1")?.rawText).toBe("Post-tool token 1");
  await channel.next({ state: "running", cursor: 2, live: { phase: "streaming", text: "Post-tool token 1 + 2" } });
  expect(liveSource.getSnapshot().get("stream-1")?.rawText).toBe("Post-tool token 1");
  expect(activeTransitions).toBe(1);

  await channel.next({
    state: "idle",
    cursor: 3,
    messages: [
      makeWireMessage({
        threadId: "stream-1",
        seq: 3,
        role: "bot",
        at: 3,
        blocks: [{ kind: "text", text: "Final committed answer" }],
      }),
    ],
  });
  expect(activeTransitions).toBe(2);
  expect(model.sources.state.getSnapshot().active?.state).toBe("done");
  expect(model.sources.state.getSnapshot().active?.text).toBe("Final committed answer");
  expect(model.sources.state.getSnapshot().active?.draftText).toBeUndefined();
  expect(liveSource.getSnapshot().get("stream-1")?.rawText).toBe("");

  while (batchWindows.length > 0) {
    batchWindows.shift()?.();
  }
  await device.settle();
  expect(model.sources.state.getSnapshot().active?.state).toBe("done");
  expect(model.sources.state.getSnapshot().active?.text).toBe("Final committed answer");
});
