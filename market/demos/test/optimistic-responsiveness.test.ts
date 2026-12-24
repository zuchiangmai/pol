import { failure, start } from "@pol/app-kit/testing";
import type { description } from "@pol/contract/svc/agent";
import type { Ret, ValueMap } from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import { projectChat } from "../src/chat.ts";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import type { RemoteAgentViewPayload } from "../src/remote.ts";
import type { DemosCtx } from "../src/studio.ts";
import { LIVE_THROTTLE_MS } from "../src/turn-store.ts";
import { viewFromGet } from "./test-entries.ts";

const city = "did:zu:city";
const owner = "did:zu:owner";

type Snapshot = Ret<typeof description, "get">;

interface WatchStream {
  readonly after: number;
  readonly job: string;
  readonly next: (snapshot: Snapshot) => Promise<void> | void;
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

test("dispatch and steer surface optimistic PendingSend in 0 ms without busy freeze, retain across job binding until committed user event lands, clear on outcome_unknown, and roll back on error", async () => {
  const streams: WatchStream[] = [];
  let startHandler: (input: Record<string, unknown>) => Promise<ValueMap> = async (input) => ({
    job: "chat-1",
    bot: String(input.bot),
    owner,
    role: "general",
    state: "running",
  });
  let sayHandler: (input: Record<string, unknown>) => Promise<ValueMap> = async (input) => ({
    job: String(input.job),
    state: "running",
  });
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
      const agent = ctx["svc.agent"];
      if (!agent) throw new Error("Missing agent service");
      demos.apply({
        ...ctx,
        "svc.agent": {
          ...agent,
          watch(...args) {
            expect(args[0]).toBe("view");
            if (args[0] !== "view") throw new Error(`Unexpected watch call ${args[0]}`);
            const [, input, next, end] = args;
            const channel: WatchStream = {
              after: Number(input.fromEntryId ?? 0),
              job: input.job,
              next: (snap) => (next as (view: RemoteAgentViewPayload) => Promise<void> | void)(viewFromGet(input.job, snap)),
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
      async agent(call, input): Promise<ValueMap> {
        if (call === "state") return { key: "ok" };
        if (call === "start") return startHandler(input);
        if (call === "say") return sayHandler(input);
        return { jobs: [], bots: [], memories: [], routines: [], channels: [] };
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

  firstStart.resolve({ job: "chat-1", bot: "demos", owner, role: "general", state: "running" });
  expect((await firstDispatch).ok).toBe(true);
  await vi.waitFor(() => expect(streams.length).toBe(1));
  await streams[0]?.next({
    job: "chat-1",
    owner,
    bot: "demos",
    steps: 1,
    tokens: 8,
    state: "done",
    text: "First answer",
    events: [
      { seq: 1, at: 1, kind: "user", data: '{"text":"First prompt","inChat":true}' },
      { seq: 2, at: 2, kind: "done", data: '{"text":"First answer","verified":true}' },
    ],
  });
  expect(model.sources.state.getSnapshot().pendingSubmissions).toBeUndefined();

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

  continuedStart.resolve({ job: "chat-1", bot: "demos", owner, role: "general", state: "running" });
  expect((await secondDispatch).ok).toBe(true);

  const snapAfterJobBound = model.sources.state.getSnapshot();
  expect(snapAfterJobBound.busy).toBe(false);
  expect(snapAfterJobBound.pendingSubmissions).toMatchObject([{ bot: "demos", job: "chat-1", afterSeq: 2, text: "Continued prompt" }]);

  await vi.waitFor(() => expect(streams.length).toBe(2));
  await streams[1]?.next({
    job: "chat-1",
    owner,
    bot: "demos",
    steps: 2,
    tokens: 16,
    state: "running",
    events: [{ seq: 3, at: 3, kind: "user", data: '{"text":"Continued prompt","inChat":true}' }],
  });

  const snapAfterCommittedUser = model.sources.state.getSnapshot();
  expect(snapAfterCommittedUser.pendingSubmissions).toBeUndefined();
  const projected = projectChat(snapAfterCommittedUser.active, snapAfterCommittedUser.libraryTasks, { owner, bot: "demos" });
  expect(projected.rows.some((row) => row.turn.kind === "user" && row.turn.text === "Continued prompt")).toBe(true);

  await streams[1]?.next({
    job: "chat-1",
    owner,
    bot: "demos",
    steps: 2,
    tokens: 20,
    state: "done",
    text: "Second answer",
    events: [{ seq: 4, at: 4, kind: "done", data: '{"text":"Second answer","verified":true}' }],
  });

  const steerGate = deferred<ValueMap>();
  sayHandler = () => steerGate.promise;
  const steerCall = model.commands.steer.run({ job: "chat-1", text: "Follow-up question" });
  await vi.waitFor(() =>
    expect(model.sources.state.getSnapshot().pendingSubmissions).toMatchObject([
      { bot: "demos", job: "chat-1", afterSeq: 4, text: "Follow-up question" },
    ]),
  );
  steerGate.resolve({ job: "chat-1", state: "running" });
  expect((await steerCall).ok).toBe(true);
  expect(model.sources.state.getSnapshot().pendingSubmissions).toMatchObject([
    { bot: "demos", job: "chat-1", afterSeq: 4, text: "Follow-up question" },
  ]);
  await vi.waitFor(() => expect(streams.length).toBe(3));
  await streams[2]?.next({
    job: "chat-1",
    owner,
    bot: "demos",
    steps: 3,
    tokens: 25,
    state: "done",
    text: "Third answer",
    events: [
      { seq: 5, at: 5, kind: "steer", data: '{"text":"Follow-up question","inChat":true}' },
      { seq: 6, at: 6, kind: "done", data: '{"text":"Third answer","verified":true}' },
    ],
  });
  expect(model.sources.state.getSnapshot().pendingSubmissions).toBeUndefined();

  const refusedStart = deferred<ValueMap>();
  startHandler = () => refusedStart.promise;
  const failedDispatch = model.commands.dispatch.run({ ask: "Will fail start", bot: "demos", continueBot: false });
  await vi.waitFor(() =>
    expect(model.sources.state.getSnapshot().pendingSubmissions).toMatchObject([{ bot: "demos", text: "Will fail start" }]),
  );
  refusedStart.reject(failure("invalid", "agent/start answered 400: Invalid request", "agent", "start"));
  expect((await failedDispatch).ok).toBe(false);
  expect(model.sources.state.getSnapshot().pendingSubmissions).toBeUndefined();

  const refusedSay = deferred<ValueMap>();
  sayHandler = () => refusedSay.promise;
  const failedSteer = model.commands.steer.run({ job: "chat-1", text: "Will fail say" });
  await vi.waitFor(() =>
    expect(model.sources.state.getSnapshot().pendingSubmissions).toMatchObject([{ bot: "demos", job: "chat-1", text: "Will fail say" }]),
  );
  refusedSay.reject(failure("invalid", "agent/say answered 400: Invalid request", "agent", "say"));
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
  lostReceiptSay.reject(failure("timeout", "agent/say: lost HTTP response", "agent", "say"));
  const uncertainOut = await uncertainSteer;
  expect(uncertainOut.ok).toBe(false);
  if (!uncertainOut.ok) expect(uncertainOut.error.code).toBe("outcome_unknown");
  expect(model.sources.state.getSnapshot().pendingSubmissions).toMatchObject([
    { operation: "agent.say", delivery: "unknown", text: "Lost receipt turn" },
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
      async agent(call, input): Promise<ValueMap> {
        if (call === "state") return { key: "ok" };
        if (call === "memory-save") return memoryHandler(input);
        if (call === "routine-save") return routineHandler(input);
        return { jobs: [], bots: [], memories: [], routines: [], channels: [] };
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
      bot: "demos",
      owner,
      role: "general",
      name: "Morning digest",
      prompt: "Summarize active proposals",
      enabled: true,
      triggerKind: "schedule",
      schedule: "0 9 * * *",
      plugins: [],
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

  const app = {
    ...demos,
    apply(ctx: DemosCtx) {
      const agent = ctx["svc.agent"];
      if (!agent) throw new Error("Missing agent service");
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
        "svc.agent": {
          ...agent,
          watch(...args) {
            expect(args[0]).toBe("view");
            if (args[0] !== "view") throw new Error(`Unexpected watch call ${args[0]}`);
            const [, input, next, end] = args;
            const channel: WatchStream = {
              after: Number(input.fromEntryId ?? 0),
              job: input.job,
              next: (snap) => (next as (view: RemoteAgentViewPayload) => Promise<void> | void)(viewFromGet(input.job, snap)),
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
      async agent(call, input): Promise<ValueMap> {
        if (call === "state") return { key: "ok" };
        if (call === "start") return { job: "stream-1", bot: String(input.bot), owner, role: "general", state: "running" };
        return { jobs: [], bots: [], memories: [], routines: [], channels: [] };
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

  const baseFrame: Snapshot = {
    job: "stream-1",
    owner,
    bot: "demos",
    steps: 1,
    tokens: 5,
    state: "running",
    events: [],
  };

  await channel.next({
    ...baseFrame,
    events: [{ seq: 1, at: 1, kind: "user", data: '{"text":"Stream test","inChat":true}' }],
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

  await channel.next({ ...baseFrame, draftText: "Token 1" });
  expect(liveSource.getSnapshot().get("stream-1")?.rawText).toBe("Token 1");
  expect(liveTransitions).toBe(1);
  expect(activeTransitions).toBe(0);
  expect(batchWindows.length).toBe(1);

  await channel.next({ ...baseFrame, draftText: "Token 1 Token 2" });
  await channel.next({ ...baseFrame, draftText: "Token 1 Token 2 Token 3" });
  await channel.next({ ...baseFrame, draftText: "Token 1 Token 2 Token 3 Token 4" });
  expect(liveTransitions).toBe(1);
  expect(activeTransitions).toBe(0);
  expect(liveSource.getSnapshot().get("stream-1")?.rawText).toBe("Token 1");

  batchWindows.shift()?.();
  await vi.waitFor(() => expect(liveSource.getSnapshot().get("stream-1")?.rawText).toBe("Token 1 Token 2 Token 3 Token 4"));
  expect(liveTransitions).toBe(2);
  expect(activeTransitions).toBe(0);
  expect(batchWindows.length).toBe(1);

  await channel.next({ ...baseFrame, draftText: "Token 1 Token 2 Token 3 Token 4 Token 5" });
  expect(liveTransitions).toBe(2);

  await channel.next({
    ...baseFrame,
    draftText: "Token 1 Token 2 Token 3 Token 4 Token 5",
    events: [{ seq: 2, at: 2, kind: "tool_call", data: '{"callId":"c1","tool":"web_search","input":{"query":"zuzalu"}}' }],
  });
  expect(activeTransitions).toBe(1);
  expect(model.sources.state.getSnapshot().active?.entries?.map((e) => e.entryId)).toEqual([1, 2]);
  expect(liveSource.getSnapshot().get("stream-1")?.rawText).toBe("Token 1 Token 2 Token 3 Token 4 Token 5");

  batchWindows.shift()?.();
  await flushMicrotasks();
  expect(activeTransitions).toBe(1);

  await channel.next({ ...baseFrame, draftText: "Post-tool token 1" });
  expect(liveSource.getSnapshot().get("stream-1")?.rawText).toBe("Post-tool token 1");
  await channel.next({ ...baseFrame, draftText: "Post-tool token 1 + 2" });
  expect(liveSource.getSnapshot().get("stream-1")?.rawText).toBe("Post-tool token 1");
  expect(activeTransitions).toBe(1);

  await channel.next({
    ...baseFrame,
    state: "done",
    text: "Final committed answer",
    events: [{ seq: 3, at: 3, kind: "done", data: '{"text":"Final committed answer","verified":true}' }],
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
